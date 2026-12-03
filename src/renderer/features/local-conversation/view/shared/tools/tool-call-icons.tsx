import {
  toolExploration,
  type Exploration,
} from "../../../projection/tool-metadata/tool-exploration";
import { getIntl } from "@/lib/i18n";
import { AppActivityIcon, SettingsGeneralIcon, StopIcon } from "@/components/shared/icons";
import { Sparkles } from "@/components/shared/icons/generic-icons";
import { cloneElement, useState, type ReactElement, type ReactNode } from "react";
import type {
  CodexCommandAction,
  CodexDynamicToolCallView,
  CodexMcpServerElicitationRequest,
  CodexTranscriptEntry,
  ProtocolAppInfo,
} from "../../../../../lib/types";
import { resolveCodexMcpVisualSource } from "../../../../../../shared/codex-mcp-tool-call";
import { normalizeAutomaticApprovalReviewPayload } from "../../../../../../shared/codex-transcript-special-items";
import { extractCommandActions } from "../../../projection/tool-metadata/command-actions";
import {
  isCurlWebSearchCommand,
  resolveConversationCommandText,
} from "../../../projection/tool-metadata/command-activity-classification";
import { getDynamicToolRegistryEntry } from "../../../projection/tool-metadata/dynamic-tool-call-utils";
import {
  resolveNodexToolActivity,
  type NodexToolActivityIcon,
} from "../../../projection/tool-metadata/nodex-tool-activity";
import { resolveThreadVisualizationCommandKind } from "../../../projection/agent-activity-v2";
import { normalizeEnvironmentAwareAppResourceSource } from "../../../../../lib/app-resource-source";
import { useTheme } from "../../../../../lib/use-theme";
import { cn } from "../../../../../lib/utils";
import type { ThreadBlockModel } from "../../../thread-stage-types";
import type { ActivitySpriteName } from "./activity-icon-swap";
import {
  AutomaticApprovalReviewIcon,
  ActivityListFilesIcon,
  ActivitySearchIcon,
  BrowserUseIcon,
  SuccessCircleIcon,
  ComputerUseIcon,
  ConnectorFallbackIcon,
  BoardIcon,
  PencilActivityIcon,
  ConnectorGlobeIcon,
  HooksIcon,
  InboxIcon,
  PageIcon,
  PluginsIcon,
  ReadingActivityIcon,
  ClockIcon,
  SidebarVisibleIcon,
  SkillIcon,
  ChatIcon,
  TerminalActivityIcon,
  DeniedCircleIcon,
  ViewImageActivityIcon,
  withActivityIconClass,
} from "@/components/shared/icons";

export type ToolActivityIconId =
  | "app"
  | "approved"
  | "automatic-review"
  | "automatic-review-denied"
  | "browser-use"
  | "chat"
  | "search"
  | "computer-use"
  | "connector"
  | "database"
  | "denied"
  | "edit-files"
  | "hooks"
  | "inbox"
  | "list-files"
  | "node-repl"
  | "page"
  | "plugin"
  | "read-files"
  | "run-command"
  | "schedule"
  | "settings"
  | "skill"
  | "stopped"
  | "view-image"
  | "visualization"
  | "web"
  | "workspace";

export type ToolActivityIconDescriptor =
  | {
      kind: "semantic";
      icon: ToolActivityIconId;
    }
  | {
      kind: "logo";
      alt: string;
      logoUrl: string | null;
      logoDarkUrl?: string | null;
      fallbackIcon: ToolActivityIconId;
    };

const ACTIVITY_ICON_CLASS_NAME = "icon-xs shrink-0 text-(--color-text-tertiary)";
const SOURCE_ICON_CLASS_NAME =
  "icon-xs shrink-0 rounded-2xs bg-token-main-surface-primary object-contain text-token-text-secondary";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  return value as Record<string, unknown>;
}

function pickFirstString(...values: Array<unknown>): string | null {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

function SemanticToolIcon({ icon, className }: { icon: ToolActivityIconId; className?: string }) {
  const iconClassName = withActivityIconClass(ACTIVITY_ICON_CLASS_NAME, className);
  switch (icon) {
    case "app":
      return <AppActivityIcon aria-hidden className={iconClassName} />;
    case "approved":
      return <SuccessCircleIcon aria-hidden className={iconClassName} />;
    case "automatic-review":
      return <AutomaticApprovalReviewIcon aria-hidden className={iconClassName} />;
    case "automatic-review-denied":
      return (
        <AutomaticApprovalReviewIcon
          aria-hidden
          className={cn(iconClassName, "text-token-editor-warning-foreground")}
        />
      );
    case "browser-use":
      return <BrowserUseIcon aria-hidden className={iconClassName} />;
    case "chat":
      return <ChatIcon className={iconClassName} />;
    case "computer-use":
      return <ComputerUseIcon aria-hidden className={iconClassName} />;
    case "connector":
      return <ConnectorFallbackIcon aria-hidden className={iconClassName} />;
    case "search":
      return <ActivitySearchIcon aria-hidden className={iconClassName} />;
    case "database":
      return <BoardIcon className={iconClassName} />;
    case "denied":
      return <DeniedCircleIcon aria-hidden className={iconClassName} />;
    case "edit-files":
      return <PencilActivityIcon aria-hidden className={iconClassName} />;
    case "hooks":
      return <HooksIcon aria-hidden className={iconClassName} />;
    case "inbox":
      return <InboxIcon className={iconClassName} />;
    case "list-files":
      return <ActivityListFilesIcon aria-hidden className={iconClassName} />;
    case "node-repl":
      return <TerminalActivityIcon aria-hidden className={iconClassName} />;
    case "page":
      return <PageIcon aria-hidden className={iconClassName} />;
    case "plugin":
      return <PluginsIcon aria-hidden className={iconClassName} />;
    case "read-files":
      return <ReadingActivityIcon aria-hidden className={iconClassName} />;
    case "schedule":
      return <ClockIcon className={iconClassName} />;
    case "settings":
      return <SettingsGeneralIcon className={iconClassName} />;
    case "skill":
      return <SkillIcon aria-hidden className={iconClassName} />;
    case "stopped":
      return <StopIcon aria-hidden className={iconClassName} />;
    case "view-image":
      return <ViewImageActivityIcon aria-hidden className={iconClassName} />;
    case "visualization":
      return <Sparkles aria-hidden className={iconClassName} />;
    case "web":
      return <ConnectorGlobeIcon aria-hidden className={iconClassName} />;
    case "workspace":
      return <SidebarVisibleIcon className={iconClassName} />;
    case "run-command":
      return <TerminalActivityIcon aria-hidden className={iconClassName} />;
  }
}

function LogoImageWithFallback({
  alt,
  className,
  fallback,
  src,
}: {
  alt: string;
  className: string;
  fallback: ReactNode;
  src: string;
}) {
  const [failed, setFailed] = useState(false);

  const [previousSrc, setPreviousSrc] = useState(src);
  if (previousSrc !== src) {
    setPreviousSrc(src);
    setFailed(false);
  }

  if (failed) return fallback;

  return (
    <img
      alt={alt}
      className={className}
      src={src}
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

export function selectConnectorLogoUrl({
  isDarkTheme,
  logoDarkUrl,
  logoUrl,
}: {
  isDarkTheme: boolean;
  logoDarkUrl?: string | null;
  logoUrl?: string | null;
}): string | null {
  const lightLogo = logoUrl?.trim() || null;
  const darkLogo = logoDarkUrl?.trim() || null;
  return isDarkTheme ? (darkLogo ?? lightLogo) : (lightLogo ?? darkLogo);
}

export function ConnectorLogo({
  alt,
  className,
  fallback,
  logoDarkUrl,
  logoUrl,
}: {
  alt: string;
  className?: string;
  fallback: ReactElement<{ className?: string }>;
  logoDarkUrl?: string | null;
  logoUrl?: string | null;
}) {
  const { resolved } = useTheme();
  const mergedClassName = cn("rounded-2xs", className);
  const src = normalizeEnvironmentAwareAppResourceSource(
    selectConnectorLogoUrl({
      isDarkTheme: resolved === "dark",
      logoDarkUrl,
      logoUrl,
    }),
    globalThis.location?.protocol ?? "app:",
  );
  const fallbackElement = cloneElement(fallback, {
    className: cn(mergedClassName, fallback.props.className),
  });

  if (!src) return fallbackElement;

  return (
    <LogoImageWithFallback
      alt={alt}
      className={mergedClassName}
      src={src}
      fallback={fallbackElement}
    />
  );
}

export function ToolActivityIcon({
  className,
  descriptor,
}: {
  className?: string;
  descriptor: ToolActivityIconDescriptor;
}) {
  if (descriptor.kind === "semantic") {
    return (
      <span data-tool-activity-icon={descriptor.icon} className="inline-flex shrink-0">
        <SemanticToolIcon icon={descriptor.icon} className={className} />
      </span>
    );
  }

  return (
    <span
      data-tool-activity-icon="logo"
      data-tool-source-icon={descriptor.alt}
      className="inline-flex shrink-0"
    >
      <ConnectorLogo
        alt={descriptor.alt}
        className={withActivityIconClass(SOURCE_ICON_CLASS_NAME, className)}
        logoUrl={descriptor.logoUrl}
        logoDarkUrl={descriptor.logoDarkUrl}
        fallback={<SemanticToolIcon icon={descriptor.fallbackIcon} className={className} />}
      />
    </span>
  );
}

export function semanticToolIcon(icon: ToolActivityIconId): ToolActivityIconDescriptor {
  return { kind: "semantic", icon };
}

export function resolveExplorationActionIcon(
  action: CodexCommandAction | Exclude<Exploration, { type: "fetch" }>,
): ToolActivityIconId {
  if (action.type === "search") return "search";
  if (action.type === "listFiles") return "list-files";
  if (
    action.type === "read" &&
    /(^|[/\\])(?:SKILL\.md|skills?)(?:$|[/\\])/iu.test(action.path || action.name || "")
  ) {
    return "skill";
  }
  if (action.type === "read") return "read-files";
  return "run-command";
}

/** A web search reads as a search, like a local one; the globe belongs to web pages. */
export function resolveWebSearchIcon(): ToolActivityIconDescriptor {
  return semanticToolIcon("search");
}

function extractLogoMetadata(value: unknown): {
  logoUrl: string | null;
  logoDarkUrl: string | null;
  nativeIconPath: string | null;
} {
  const record = asRecord(value);
  if (!record) return { logoUrl: null, logoDarkUrl: null, nativeIconPath: null };

  const nestedSources = [
    record,
    asRecord(record.source),
    asRecord(record.server),
    asRecord(record.app),
    asRecord(record.connector),
    asRecord(record.plugin),
    asRecord(record.meta),
    asRecord(record.metadata),
  ].filter((entry): entry is Record<string, unknown> => Boolean(entry));

  for (const candidate of nestedSources) {
    const logoUrl = pickFirstString(
      candidate.logoUrl,
      candidate.logo_url,
      candidate.logoPath,
      candidate.logo_path,
    );
    const logoDarkUrl = pickFirstString(
      candidate.logoDarkUrl,
      candidate.logoUrlDark,
      candidate.logo_url_dark,
      candidate.logoDarkURL,
    );
    const nativeIconPath = pickFirstString(
      candidate.nativeAppIconPath,
      candidate.appIconPath,
      candidate.iconPath,
    );
    if (logoUrl || logoDarkUrl || nativeIconPath) {
      return { logoUrl, logoDarkUrl, nativeIconPath };
    }
  }

  return { logoUrl: null, logoDarkUrl: null, nativeIconPath: null };
}

export function resolveMcpSourceIcon(
  item: CodexTranscriptEntry,
  resolvedApps: readonly ProtocolAppInfo[] = [],
): ToolActivityIconDescriptor {
  const payload = item.mcpToolCall;
  if (!payload) return semanticToolIcon("connector");
  const source = resolveCodexMcpVisualSource({
    functionName: payload.functionName,
    invocation: payload.invocation,
    resolvedApps,
    source: payload.source,
  });
  if (!source) return semanticToolIcon("connector");

  const fallbackIcon: ToolActivityIconId =
    source.key === "browser-use"
      ? "browser-use"
      : source.key === "computer-use" || source.key.startsWith("native-app:")
        ? "computer-use"
        : source.key === "server:node_repl" || source.key === "server:cua_repl"
          ? "node-repl"
          : "connector";
  if (source.logoUrl || source.logoUrlDark) {
    return {
      kind: "logo",
      alt: getIntl().formatMessage(
        { id: "conversation.toolCallIcons.logo", defaultMessage: "{name} logo" },
        { name: source.name },
      ),
      logoUrl: source.logoUrl,
      logoDarkUrl: source.logoUrlDark,
      fallbackIcon,
    };
  }
  return semanticToolIcon(fallbackIcon);
}

const NODEX_TOOL_ACTIVITY_ICONS: Readonly<Record<NodexToolActivityIcon, ToolActivityIconId>> = {
  account: "settings",
  chat: "chat",
  database: "database",
  inbox: "inbox",
  page: "page",
  plugin: "plugin",
  project: "list-files",
  schedule: "schedule",
  search: "search",
  task: "app",
  terminal: "node-repl",
  workspace: "workspace",
};

export function resolveNodexToolActivityIcon(
  icon: NodexToolActivityIcon,
): ToolActivityIconDescriptor {
  return semanticToolIcon(NODEX_TOOL_ACTIVITY_ICONS[icon]);
}

export function resolveDynamicToolFallbackIcon(
  call: CodexDynamicToolCallView,
): ToolActivityIconDescriptor {
  const activity = toolExploration(call);
  if (activity)
    return semanticToolIcon(
      activity.type === "fetch" ? "search" : resolveExplorationActionIcon(activity),
    );
  if (call.tool === "js") return semanticToolIcon("node-repl");
  return semanticToolIcon(call.namespace === "codex_app" ? "app" : "plugin");
}

export function resolveMcpElicitationIcon(
  request: CodexMcpServerElicitationRequest,
): ToolActivityIconDescriptor {
  const metaLogo = extractLogoMetadata(request.meta);
  const normalizedServer = request.serverName.trim().toLowerCase();
  if (metaLogo.logoUrl || metaLogo.logoDarkUrl || metaLogo.nativeIconPath) {
    return {
      kind: "logo",
      alt: getIntl().formatMessage(
        { id: "conversation.toolCallIcons.logo", defaultMessage: "{name} logo" },
        { name: request.serverName },
      ),
      logoUrl: metaLogo.nativeIconPath ?? metaLogo.logoUrl,
      logoDarkUrl: metaLogo.logoDarkUrl,
      fallbackIcon: request.kind === "toolSuggestion" ? "plugin" : "connector",
    };
  }
  if (normalizedServer.includes("browser-use")) return semanticToolIcon("browser-use");
  if (normalizedServer.includes("computer-use") || normalizedServer.includes("computer use")) {
    return semanticToolIcon("computer-use");
  }
  return semanticToolIcon(request.kind === "toolSuggestion" ? "plugin" : "connector");
}

export function resolveApprovalIcon(status: string | undefined): ToolActivityIconDescriptor | null {
  if (status === "approved") return semanticToolIcon("approved");
  if (status === "denied" || status === "aborted" || status === "declined" || status === "failed") {
    return semanticToolIcon("denied");
  }
  return null;
}

export function resolveToolActivityEntryIcon(
  block: Extract<ThreadBlockModel, { type: "agentActivityGroup" }>["entries"][number],
  resolvedApps: readonly ProtocolAppInfo[],
): ToolActivityIconDescriptor | null {
  if (block.type === "webSearch") return resolveWebSearchIcon();
  if (block.type === "fileChange") return semanticToolIcon("edit-files");
  if (block.type === "exec") {
    const actions = extractCommandActions(block.entry);
    const explorationAction = actions.findLast(
      (action) => action.type === "read" || action.type === "search" || action.type === "listFiles",
    );
    if (explorationAction) return semanticToolIcon(resolveExplorationActionIcon(explorationAction));

    if (block.entry.executionStatus === "interrupted" || block.status === "interrupted") {
      return semanticToolIcon("stopped");
    }

    const command = resolveConversationCommandText(block.entry);
    if (command && isCurlWebSearchCommand(command)) return semanticToolIcon("web");
    if (command && resolveThreadVisualizationCommandKind(command) != null) {
      return semanticToolIcon("visualization");
    }
    return semanticToolIcon("run-command");
  }
  if (block.type === "automaticApprovalReview") {
    return semanticToolIcon(
      normalizeAutomaticApprovalReviewPayload(block.entry.rawItem)?.status === "denied"
        ? "automatic-review-denied"
        : "automatic-review",
    );
  }
  if (block.type === "hook") return semanticToolIcon("hooks");
  if (block.type === "imageView") return semanticToolIcon("view-image");
  if (block.type === "mcpToolCall") return resolveMcpSourceIcon(block.entry, resolvedApps);
  if (block.type === "dynamicToolCall") {
    const call = block.entry.dynamicToolCall;
    if (!call) return null;

    const nodexActivity = resolveNodexToolActivity(call);
    if (nodexActivity) return resolveNodexToolActivityIcon(nodexActivity.icon);

    const registryEntry = getDynamicToolRegistryEntry(call);
    if (
      registryEntry?.rendererKind === "settings" ||
      registryEntry?.rendererKind === "automationUpdate"
    ) {
      return semanticToolIcon("settings");
    }
    if (registryEntry?.rendererKind === "chromeTabContext") return semanticToolIcon("web");
    return resolveDynamicToolFallbackIcon(call);
  }
  return null;
}

/** The glyph family an icon belongs to; consecutive activities in one family keep the icon still. */
export function resolveToolActivityIconKey(descriptor: ToolActivityIconDescriptor): string {
  return descriptor.kind === "semantic"
    ? descriptor.icon
    : `logo:${descriptor.logoUrl ?? descriptor.logoDarkUrl ?? descriptor.alt}`;
}

/**
 * The animated stand-in a running activity shows in a live group header. Shell work thinks,
 * reads turn pages, local searches scan, and browser or computer control moves a cursor; edits,
 * native web searches and other tools keep their static glyph.
 */
export function resolveToolActivitySprite(
  entry: Extract<ThreadBlockModel, { type: "agentActivityGroup" }>["entries"][number],
  descriptor: ToolActivityIconDescriptor,
): ActivitySpriteName | null {
  const icon = descriptor.kind === "semantic" ? descriptor.icon : descriptor.fallbackIcon;
  switch (icon) {
    case "run-command":
    case "node-repl":
      return "code-thinking";
    case "read-files":
    case "skill":
      return entry.type === "exec" ? "reading" : null;
    case "search":
    case "list-files":
      return entry.type === "exec" ? "code-searching" : null;
    case "web":
      return entry.type === "exec" ? "web-search" : null;
    case "browser-use":
    case "computer-use":
      return "computer";
    default:
      return null;
  }
}

export const toolCallIconTestHelpers = {
  resolveApprovalIcon,
  resolveExplorationActionIcon,
  selectConnectorLogoUrl,
};
