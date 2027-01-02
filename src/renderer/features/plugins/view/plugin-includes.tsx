import { keepActivationKeys } from "@/lib/react-event-ownership";
import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { useOpenSkill } from "@/features/skills/open-skill";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { Children, createElement, useState, type ReactNode } from "react";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { RefreshArrowsIcon } from "@/components/shared/icons/customize-action-icons";
import {
  CheckmarkMdIcon,
  ChevronDownSmIcon,
  GearIcon20,
  HookIcon,
  ProfileLockIcon,
  ServerIcon,
  SlashCircleIcon,
  WarningCircleIcon,
} from "@/components/shared/icons/plugin-detail-icons";
import { Unlink16Glyph } from "@/components/shared/icons/outline-glyphs";
import { skillFallbackIcon } from "@/components/shared/icons/skill-fallback-icons";
import { NodexSwitch } from "@/components/ui/button";
import { CardTile } from "@/components/ui/card-tile";
import { DetailSection } from "@/components/ui/detail-page";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { CustomizeNavigation } from "../customize-navigation";
import {
  INCLUDED_ITEMS_VISIBLE_LIMIT,
  includedItemsShowMoreLabel,
  pluginDisabledReasonLabel,
  skillDisplayName,
  skillShortDescription,
} from "../model/plugin-detail-model";
import { pluginMutationSucceeded } from "../model/mutation-result";
import {
  usePluginManagement,
  type PluginContext,
  type PluginDetailView,
  type SkillContentsSelector,
} from "../plugin-management";
import { appViewFromDetail } from "../model/app-model";
import { AppLogo, AppToolsDialog, useAppEnabledToggle } from "./app-tools-dialog";
import { DetailDialog } from "./detail-dialog";
import { PluginLogoImage, pluginLogoSource } from "./plugin-logo";
import { PluginWorksWith } from "./plugin-works-with";
import { SkillInstructions } from "./skill-preview-modal";
import { isCodexOnlyServer } from "../model/plugin-agent-support";
import { ModContributionsSection } from "./mod-contributions";
import { pluginDisplayName } from "../model/plugin-labels";
import { modExtendsNodex } from "../../../../shared/mods/manifest";

export type PluginApp = PluginDetailView["apps"][number];
type PluginSkill = PluginDetailView["skills"][number];

interface PreviewItem {
  readonly key: string;
  readonly icon: ReactNode;
  readonly label: string;
}

/**
 * Up to five rows, then a row that reveals the rest: "See A, B, and 3 more" behind up to three
 * stacked icons. Once everything shows, the same row folds it back.
 */
function IncludedItemsList({
  previewItems,
  children,
}: {
  readonly previewItems?: readonly PreviewItem[];
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  const items = Children.toArray(children);
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? items : items.slice(0, INCLUDED_ITEMS_VISIBLE_LIMIT);
  const hiddenCount = items.length - visible.length;
  const hiddenPreviews = previewItems?.slice(visible.length) ?? null;
  return (
    <>
      {visible}
      {items.length > INCLUDED_ITEMS_VISIBLE_LIMIT ? (
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-h-(--height-token-row) w-full cursor-interaction items-center gap-3 rounded-(--radius-token-row) px-(--padding-row-x) py-(--padding-row-y) text-start text-sm leading-relaxed font-normal text-token-description-foreground outline-hidden hover:text-token-foreground focus-visible:text-token-foreground"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            intl.formatMessage({
              id: "plugins.pluginIncludes.showLess",
              defaultMessage: "Show less",
            })
          ) : (
            <>
              {hiddenPreviews == null ? null : (
                <span aria-hidden className="flex h-10 w-8 shrink-0 items-center">
                  {hiddenPreviews.slice(0, 3).map((item) => (
                    <span
                      key={item.key}
                      className="-ms-2 flex size-4 items-center justify-center overflow-hidden rounded-sm border border-(--color-border) bg-(--color-surface) first:ms-0"
                    >
                      {item.icon}
                    </span>
                  ))}
                </span>
              )}
              {includedItemsShowMoreLabel(
                hiddenPreviews?.map((item) => item.label) ?? null,
                hiddenCount,
                intl,
              )}
            </>
          )}
        </button>
      ) : null}
    </>
  );
}

/** A 28px slot holding a status glyph at the end of a row. */
function RowStatus({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <span
      role="img"
      aria-label={label}
      className="flex size-7 items-center justify-center rounded-md text-token-description-foreground"
    >
      {children}
    </span>
  );
}

function stopPropagation(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

/**
 * The "● Connected ⌄" pill of a connected app. Its menu reconnects the app in the browser and,
 * when the account allows it, disconnects it.
 */
function AppConnectedMenu({
  app,
  context,
  onConnect,
}: {
  readonly app: PluginApp;
  readonly context: PluginContext;
  readonly onConnect: (app: PluginApp) => void;
}) {
  const intl = useIntl();
  const management = usePluginManagement(context);
  const [disconnecting, setDisconnecting] = useState(false);
  const canReconnect = app.installUrl != null;
  const disconnect = async () => {
    setDisconnecting(true);
    return runWithCleanup(
      async () => {
        const result = await management.disconnectApp({ appId: app.id });
        if (!pluginMutationSucceeded(result)) throw new Error(result.error.message);
        if (result.refreshFailures.length > 0)
          toast.warning(
            intl.formatMessage({
              id: "plugins.pluginIncludes.refreshAfterDisconnectFailed",
              defaultMessage: "App disconnected, but couldn't refresh apps",
            }),
          );
        else
          toast.success(
            intl.formatMessage({
              id: "plugins.pluginIncludes.disconnected",
              defaultMessage: "App disconnected",
            }),
          );
      },
      {
        onError: () => {
          toast.danger(
            intl.formatMessage({
              id: "plugins.pluginIncludes.disconnectFailed",
              defaultMessage: "Couldn't disconnect app",
            }),
          );
        },
        cleanup: () => {
          setDisconnecting(false);
        },
      },
    );
  };
  const connected = (
    <>
      <span className="size-1.5 shrink-0 rounded-full bg-(--color-chart-green)" />
      {intl.formatMessage({
        id: "plugins.pluginIncludes.connected",
        defaultMessage: "Connected",
      })}
    </>
  );
  if (!canReconnect && !app.canDisconnect) {
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-sm text-token-text-secondary">
        {connected}
      </span>
    );
  }
  return (
    <div role="presentation" onClick={stopPropagation} onKeyDown={keepActivationKeys}>
      <NodexDropdownMenu
        align="end"
        contentWidth="xs"
        disabled={disconnecting}
        triggerButton={
          <ToolbarButton
            color="outline"
            aria-busy={disconnecting || undefined}
            className="gap-1.5 text-sm"
          >
            {disconnecting ? <ActivitySpinnerIcon className="icon-xxs" /> : null}
            <span className="flex items-center gap-1.5">
              {disconnecting ? "Disconnecting…" : connected}
            </span>
            <ChevronDownSmIcon className="icon-2xs shrink-0 text-token-description-foreground" />
          </ToolbarButton>
        }
      >
        {canReconnect ? (
          <NodexDropdownItem leftSlot={<RefreshArrowsIcon />} onSelect={() => onConnect(app)}>
            {intl.formatMessage({
              id: "plugins.pluginIncludes.reconnect",
              defaultMessage: "Reconnect",
            })}
          </NodexDropdownItem>
        ) : null}
        {canReconnect && app.canDisconnect ? <NodexDropdownSeparator /> : null}
        {app.canDisconnect ? (
          <NodexDropdownItem
            leftSlot={<Unlink16Glyph />}
            tone="danger"
            onSelect={() => void disconnect()}
          >
            {intl.formatMessage({
              id: "plugins.pluginIncludes.disconnect",
              defaultMessage: "Disconnect",
            })}
          </NodexDropdownItem>
        ) : null}
      </NodexDropdownMenu>
    </div>
  );
}

function appCategory(app: PluginApp, intl: IntlShape = getIntl()): string {
  const category =
    app.category?.trim() ||
    intl.formatMessage({ id: "plugins.pluginIncludes.other", defaultMessage: "Other" });
  return `${category.slice(0, 1).toUpperCase()}${category.slice(1).toLowerCase()}`;
}

/** The apps a plugin connects, grouped by category when there is more than one. */
function AppsSection({
  view,
  context,
  navigation,
  onConnect,
}: {
  readonly view: PluginDetailView;
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
  readonly onConnect: (app: PluginApp) => void;
}) {
  const intl = useIntl();
  const toggle = useAppEnabledToggle(context);
  const [toolsAppId, setToolsAppId] = useState<string | null>(null);
  const installed = view.summary.installed;
  const pluginBlocked = view.summary.availability === "DISABLED_BY_ADMIN";
  const groups = new Map<string, PluginApp[]>();
  for (const app of view.apps) {
    const category = appCategory(app, intl);
    groups.set(category, [...(groups.get(category) ?? []), app]);
  }
  const showCategoryHeadings = groups.size > 1;
  // A blocked app's tools can't be opened, and close if the app becomes blocked.
  const toolsApp = pluginBlocked
    ? null
    : (view.apps.find((app) => app.id === toolsAppId && app.connectionState !== "unavailable") ??
      null);

  const row = (app: PluginApp) => {
    const icon = <AppLogo app={appViewFromDetail(app)} className="icon-md" />;
    const blockedTooltip = pluginBlocked
      ? pluginDisabledReasonLabel(
          view.summary.disabledReason,
          intl.formatMessage({
            id: "plugins.pluginIncludes.pluginDisabled",
            defaultMessage: "This app can’t be used while the Mod is disabled",
          }),
        )
      : app.connectionState === "unavailable"
        ? intl.formatMessage({
            id: "plugins.pluginIncludes.appUnavailable",
            defaultMessage: "This app isn’t available",
          })
        : null;
    if (blockedTooltip != null) {
      return (
        <CardTile
          key={app.id}
          disabled
          tooltip={blockedTooltip}
          icon={icon}
          iconContainerVariant="outline"
          title={app.name}
          description={
            app.description ??
            intl.formatMessage({
              id: "plugins.pluginIncludes.noDescription",
              defaultMessage: "No description",
            })
          }
          descriptionClassName="line-clamp-1"
          contentClassName="opacity-60"
          actions={
            pluginBlocked ? (
              <NodexTooltip
                tooltipContent={intl.formatMessage({
                  id: "plugins.pluginIncludes.adminDisabled",
                  defaultMessage: "Disabled by admin",
                })}
                side="top"
              >
                <span
                  role="img"
                  aria-label={intl.formatMessage({
                    id: "plugins.pluginIncludes.adminDisabled",
                    defaultMessage: "Disabled by admin",
                  })}
                >
                  <ProfileLockIcon className="icon-sm shrink-0" />
                </span>
              </NodexTooltip>
            ) : undefined
          }
        />
      );
    }
    const accessible = app.accessible ?? app.connectionState === "connected";
    const connect = (
      <ToolbarButton
        color="outline"
        className="shrink-0"
        disabled={app.installUrl == null}
        onClick={(event) => {
          event.stopPropagation();
          onConnect(app);
        }}
      >
        {intl.formatMessage({ id: "plugins.pluginIncludes.connect", defaultMessage: "Connect" })}
      </ToolbarButton>
    );
    let actions: ReactNode = null;
    if (accessible && installed) {
      actions =
        app.enabled === false ? (
          connect
        ) : (
          <AppConnectedMenu app={app} context={context} onConnect={onConnect} />
        );
    } else if (accessible) {
      actions =
        app.enabled === false ? (
          <RowStatus
            label={intl.formatMessage({
              id: "plugins.pluginIncludes.appDisabled",
              defaultMessage: "App disabled",
            })}
          >
            <SlashCircleIcon className="icon-sm" />
          </RowStatus>
        ) : (
          <RowStatus
            label={intl.formatMessage({
              id: "plugins.pluginIncludes.appEnabled",
              defaultMessage: "App enabled",
            })}
          >
            <CheckmarkMdIcon className="icon-sm" />
          </RowStatus>
        );
    } else if (installed) {
      actions = connect;
    }
    return (
      <CardTile
        key={app.id}
        className="group justify-center border-none"
        icon={icon}
        iconContainerVariant="outline"
        title={app.name}
        description={
          app.description ??
          intl.formatMessage({
            id: "plugins.pluginIncludes.noDescription",
            defaultMessage: "No description",
          })
        }
        descriptionClassName="line-clamp-1"
        actions={actions}
        onClick={() => setToolsAppId(app.id)}
      />
    );
  };

  return (
    <DetailSection
      title={intl.formatMessage({ id: "plugins.pluginIncludes.apps", defaultMessage: "Apps" })}
      count={view.apps.length}
      inset={false}
    >
      <div className="flex flex-col gap-3">
        {[...groups].map(([category, apps], index) => (
          <div
            key={category}
            className={cn("flex flex-col gap-2", showCategoryHeadings && index > 0 && "pt-2")}
          >
            {showCategoryHeadings ? (
              <div className="px-(--padding-row-x) text-sm text-tertiary">{category}</div>
            ) : null}
            <IncludedItemsList
              previewItems={apps.map((app) => ({
                key: `app-${app.id}`,
                label: app.name,
                icon: <AppLogo app={appViewFromDetail(app)} className="icon-xs" />,
              }))}
            >
              {apps.map(row)}
            </IncludedItemsList>
          </div>
        ))}
      </div>
      <AppToolsDialog
        context={context}
        app={toolsApp == null ? null : appViewFromDetail(toolsApp)}
        toggle={toggle}
        showEnableToggle={installed}
        onOpenChange={(open) => {
          if (!open) setToolsAppId(null);
        }}
        onStartChat={(prompt) => {
          setToolsAppId(null);
          navigation.onStartChat(prompt);
        }}
      />
    </DetailSection>
  );
}

function capitalize(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

/** One MCP server: the plugin's logo, its name, its settings, and its switch once installed. */
function McpServerRow({
  view,
  server,
  context,
  navigation,
}: {
  readonly view: PluginDetailView;
  readonly server: PluginDetailView["mcpServerStates"][number];
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const management = usePluginManagement(context);
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const [updating, setUpdating] = useState(false);
  const enabled = optimistic ?? server.enabled;
  const logo = pluginLogoSource(view.row);
  const settingsLabel = server.installed
    ? intl.formatMessage({
        id: "plugins.pluginIncludes.openMcpSettings",
        defaultMessage: "Open MCP settings",
      })
    : intl.formatMessage({
        id: "plugins.pluginIncludes.setupMcp",
        defaultMessage: "Set up in MCP settings",
      });
  const toggleLabel = enabled
    ? intl.formatMessage({
        id: "plugins.pluginIncludes.disableMcp",
        defaultMessage: "Disable MCP server",
      })
    : intl.formatMessage({
        id: "plugins.pluginIncludes.enableMcp",
        defaultMessage: "Enable MCP server",
      });
  const setEnabled = async (next: boolean) => {
    setOptimistic(next);
    setUpdating(true);
    return runWithCleanup(
      async () => {
        const result = await management.setPluginMcpServerEnabled({
          ...view.row.selector,
          name: server.name,
          enabled: next,
        });
        if (!pluginMutationSucceeded(result)) throw new Error(result.error.message);
      },
      {
        onError: () => {
          setOptimistic(null);
          toast.danger(
            intl.formatMessage({
              id: "plugins.pluginIncludes.updateMcpFailed",
              defaultMessage: "Failed to update MCP server",
            }),
          );
        },
        cleanup: () => {
          setUpdating(false);
        },
      },
    );
  };
  return (
    <CardTile
      className={cn("group", server.installed && !enabled && "opacity-60")}
      iconContainer={false}
      icon={
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md">
          <PluginLogoImage
            source={logo}
            className="icon-sm rounded-2xs"
            fallback={<ServerIcon className="icon-xs text-(--color-text-secondary)" />}
          />
        </span>
      }
      title={capitalize(server.name)}
      description={
        view.row.summary.installed && isCodexOnlyServer(view.agentSupport, server.name)
          ? intl.formatMessage({
              id: "plugins.pluginIncludes.needsSignIn",
              defaultMessage: "Codex only · needs sign-in",
            })
          : undefined
      }
      actions={
        <>
          <NodexTooltip tooltipContent={settingsLabel} side="top">
            <ToolbarButton
              color="ghost"
              uniform
              aria-label={settingsLabel}
              onClick={() => navigation.onOpenSettings()}
            >
              <GearIcon20 className="icon-sm" />
            </ToolbarButton>
          </NodexTooltip>
          {server.installed ? (
            <NodexTooltip tooltipContent={toggleLabel} side="top">
              <span className="flex items-center">
                <NodexSwitch
                  ariaLabel={intl.formatMessage({
                    id: "plugins.pluginIncludes.toggleMcp",
                    defaultMessage: "Toggle MCP server enabled state",
                  })}
                  checked={enabled}
                  disabled={updating || !server.canSetEnabled}
                  onCheckedChange={(next) => void setEnabled(next)}
                />
              </span>
            </NodexTooltip>
          ) : null}
        </>
      }
    />
  );
}

/** The MCP servers a plugin declares, framed with the plugin's logo. */
function McpServersSection({
  view,
  context,
  navigation,
}: {
  readonly view: PluginDetailView;
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const servers =
    view.mcpServerStates.length > 0
      ? view.mcpServerStates
      : view.mcpServers.map((name) => ({
          name,
          configKey: null,
          enabled: true,
          installed: false,
          canSetEnabled: false,
        }));
  return (
    <DetailSection
      title={intl.formatMessage({
        id: "plugins.pluginIncludes.mcpServers",
        defaultMessage: "MCP servers",
      })}
      count={servers.length}
      inset={false}
    >
      <IncludedItemsList>
        {servers.map((server) => (
          <McpServerRow
            key={server.name}
            view={view}
            server={server}
            context={context}
            navigation={navigation}
          />
        ))}
      </IncludedItemsList>
    </DetailSection>
  );
}

function skillContentsSelector(
  view: PluginDetailView,
  skill: PluginSkill,
): SkillContentsSelector | null {
  if (skill.path != null) return { path: skill.path };
  const remotePluginId = view.summary.remotePluginId;
  if (view.summary.source.type !== "remote" || remotePluginId == null) return null;
  return {
    remoteMarketplaceName: view.row.marketplace.name,
    remotePluginId,
    skillName: skill.name,
  };
}

/** A skill's own icon, else the glyph its name suggests. */
function SkillIcon({
  skill,
  className,
}: {
  readonly skill: PluginSkill;
  readonly className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = skill.iconUrl ?? skill.interface?.iconSmallUrl ?? null;
  if (url != null && failedUrl !== url) {
    return (
      <span className={cn("block overflow-hidden rounded-2xs", className)}>
        <img
          src={url}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          className="size-full object-contain"
          onError={() => setFailedUrl(url)}
        />
      </span>
    );
  }
  return createElement(skillFallbackIcon(skill), {
    className: cn("rounded-2xs text-(--color-text-secondary)", className),
  });
}

/**
 * One included skill. Clicking it previews the skill's instructions; an installed plugin's skill
 * can be opened, revealed, copied, or tried from there.
 */
function PluginSkillRow({
  view,
  skill,
  context,
}: {
  readonly view: PluginDetailView;
  readonly skill: PluginSkill;
  readonly context: PluginContext;
}) {
  const intl = useIntl();
  const openSkill = useOpenSkill();
  const [open, setOpen] = useState(false);
  const title = skillDisplayName(skill);
  const description = skillShortDescription(skill);
  const icon = (
    <span className="flex size-8 shrink-0 items-center justify-center">
      <SkillIcon skill={skill} className="icon-md" />
    </span>
  );

  if (view.summary.availability === "DISABLED_BY_ADMIN") {
    return (
      <CardTile
        disabled
        tooltip={pluginDisabledReasonLabel(
          view.summary.disabledReason,
          intl.formatMessage({
            id: "plugins.pluginIncludes.skillUnavailable",
            defaultMessage: "This skill can’t be viewed because the Mod is unavailable",
          }),
          intl,
        )}
        icon={icon}
        iconContainer={false}
        title={title}
        description={description}
        descriptionClassName="line-clamp-1"
        contentClassName="opacity-60"
      />
    );
  }

  // An installed plugin's skill acts as the installed skill it matches; one not found locally
  // previews like a skill of a plugin that isn't installed.
  const installedSkill = view.summary.installed ? skill.installedSkill : null;
  const dimmed = installedSkill != null && !installedSkill.enabled;
  return (
    <>
      <CardTile
        className="justify-center border-none text-base select-none"
        contentClassName={dimmed ? "opacity-60" : undefined}
        icon={icon}
        iconContainer={false}
        title={title}
        description={description}
        descriptionClassName="line-clamp-1"
        onClick={() => {
          if (!installedSkill || context.hostId !== "local") {
            setOpen(true);
            return;
          }
          void openSkill({
            ...context,
            name: skill.name,
            path: installedSkill.path,
            destination: "customize",
          }).then((opened) => {
            if (!opened) setOpen(true);
          });
        }}
      />
      <DetailDialog
        iconShape="rounded"
        open={open}
        onOpenChange={setOpen}
        icon={<SkillIcon skill={skill} className="icon-md" />}
        title={title}
        titleText={title}
        description={description}
        footer={
          <ToolbarButton color="primary" className="rounded-full" onClick={() => setOpen(false)}>
            {intl.formatMessage({ id: "plugins.pluginIncludes.close", defaultMessage: "Close" })}
          </ToolbarButton>
        }
      >
        <h2 className="flex min-h-7 items-center gap-1.5 text-lg leading-6 font-medium select-none">
          {intl.formatMessage({ id: "plugins.pluginIncludes.skill", defaultMessage: "Skill" })}
        </h2>
        <SkillInstructions context={context} selector={skillContentsSelector(view, skill)} />
      </DetailDialog>
    </>
  );
}

function SkillsSection({
  view,
  context,
}: {
  readonly view: PluginDetailView;
  readonly context: PluginContext;
}) {
  const intl = useIntl();
  return (
    <DetailSection
      title={intl.formatMessage({ id: "plugins.pluginIncludes.skills", defaultMessage: "Skills" })}
      count={view.skills.length}
      inset={false}
    >
      <IncludedItemsList
        previewItems={view.skills.map((skill) => ({
          key: `skill-${skill.path ?? skill.name}`,
          label: skillDisplayName(skill),
          icon: <SkillIcon skill={skill} className="icon-xs" />,
        }))}
      >
        {view.skills.map((skill) => (
          <PluginSkillRow
            key={skill.path ?? skill.name}
            view={view}
            skill={skill}
            context={context}
          />
        ))}
      </IncludedItemsList>
    </DetailSection>
  );
}

/** The plugin's lifecycle hooks, as one row, flagging hooks that need review before they run. */
function HooksSection({
  view,
  context,
  navigation,
}: {
  readonly view: PluginDetailView;
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const management = usePluginManagement(context);
  const [trusting, setTrusting] = useState(false);
  const installed = view.summary.installed;
  const needsReview = view.hooksNeedingReviewCount;
  const trustAll = async () => {
    setTrusting(true);
    return runWithCleanup(
      async () => {
        const result = await management.trustAllPluginHooks(view.row.selector);
        if (!pluginMutationSucceeded(result)) throw new Error(result.error.message);
      },
      {
        onError: () => {
          toast.danger(
            intl.formatMessage({
              id: "plugins.pluginIncludes.trustFailed",
              defaultMessage: "Failed to trust hooks",
            }),
          );
        },
        cleanup: () => {
          setTrusting(false);
        },
      },
    );
  };
  let actions: ReactNode = null;
  if (installed && needsReview > 0) {
    actions = (
      <span className="flex items-center gap-2">
        <ToolbarButton color="secondary" loading={trusting} onClick={() => void trustAll()}>
          {intl.formatMessage({
            id: "plugins.pluginIncludes.trustAll",
            defaultMessage: "Trust all",
          })}
        </ToolbarButton>
        <ToolbarButton color="secondary" onClick={navigation.onOpenHooksSettings}>
          {intl.formatMessage({ id: "plugins.pluginIncludes.review", defaultMessage: "Review" })}
        </ToolbarButton>
      </span>
    );
  } else if (installed) {
    actions = (
      <NodexTooltip
        tooltipContent={intl.formatMessage({
          id: "plugins.pluginIncludes.manageSettings",
          defaultMessage: "Manage in settings",
        })}
        side="top"
      >
        <ToolbarButton
          color="ghost"
          uniform
          aria-label={intl.formatMessage({
            id: "plugins.pluginIncludes.manageSettings",
            defaultMessage: "Manage in settings",
          })}
          onClick={navigation.onOpenHooksSettings}
        >
          <GearIcon20 className="icon-sm" />
        </ToolbarButton>
      </NodexTooltip>
    );
  }
  return (
    <DetailSection
      title={intl.formatMessage({ id: "plugins.pluginIncludes.hooks", defaultMessage: "Hooks" })}
      inset={false}
    >
      <CardTile
        iconContainerVariant="outline"
        icon={<HookIcon className="text-(--color-text-secondary)" />}
        title={intl.formatMessage({ id: "plugins.pluginIncludes.hooks", defaultMessage: "Hooks" })}
        description={
          <div className="flex flex-col gap-1">
            {intl.formatMessage({
              id: "plugins.pluginIncludes.hooksDescription",
              defaultMessage: "Run deterministic scripts during the task lifecycle",
            })}
            {installed && needsReview > 0 ? (
              <span className="flex items-center gap-1 text-token-foreground">
                <WarningCircleIcon className="icon-2xs shrink-0 text-(--color-text-warning)" />
                {intl.formatMessage(
                  {
                    id: "plugins.pluginIncludes.reviewHooks",
                    defaultMessage:
                      "{count, plural, one {# hook needs review before it can run} other {# hooks need review before they can run}}",
                  },
                  { count: needsReview },
                )}
              </span>
            ) : null}
          </div>
        }
        descriptionClassName="text-xs leading-4"
        actions={actions}
      />
    </DetailSection>
  );
}

/**
 * Everything a Mod brings: what it adds to Nodex, then what it gives Agents (apps, MCP servers,
 * the plugins it works with, skills and hooks).
 */
export function PluginIncludes({
  view,
  context,
  navigation,
  onConnectApp,
  onRetryDetail,
}: {
  readonly view: PluginDetailView;
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
  /** Opens an app's connection page; the page refreshes its connections on return. */
  readonly onConnectApp: (app: PluginApp) => void;
  readonly onRetryDetail: () => void;
}) {
  const { locale } = useIntl();
  const sections = [
    modExtendsNodex(view.mod) || view.modDiagnostics?.messages.length ? (
      <ModContributionsSection
        key="nodex"
        mod={view.mod}
        name={pluginDisplayName(view, locale)}
        navigation={navigation}
        diagnostics={view.modDiagnostics}
        runningId={view.summary.installed && view.summary.enabled ? view.summary.id : undefined}
      />
    ) : null,
    view.apps.length > 0 ? (
      <AppsSection
        key="apps"
        view={view}
        context={context}
        navigation={navigation}
        onConnect={onConnectApp}
      />
    ) : null,
    view.mcpServers.length > 0 ? (
      <McpServersSection key="mcp" view={view} context={context} navigation={navigation} />
    ) : null,
    view.worksWith?.available ? (
      <PluginWorksWith key="works-with" worksWith={view.worksWith} onRetry={onRetryDetail} />
    ) : null,
    view.skills.length > 0 ? <SkillsSection key="skills" view={view} context={context} /> : null,
    view.hooks.length > 0 ? (
      <HooksSection key="hooks" view={view} context={context} navigation={navigation} />
    ) : null,
  ].filter((section) => section != null);
  if (sections.length === 0) return null;
  return (
    <div id="plugin-includes" className="contents [--radius-token-row:var(--radius-lg)]">
      <div className="flex flex-col gap-(--detail-page-section-gap) empty:hidden">{sections}</div>
    </div>
  );
}
