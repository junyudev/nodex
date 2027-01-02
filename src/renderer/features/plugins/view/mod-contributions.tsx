import type { ReactNode } from "react";
import {
  AppshotWindow16Glyph,
  Keyboard16Glyph,
  ShieldCheckmark16Glyph,
} from "@/components/shared/icons/outline-glyphs";
import { WarningCircleIcon } from "@/components/shared/icons/plugin-detail-icons";
import { NodexSwitch } from "@/components/ui/button";
import { CardTile } from "@/components/ui/card-tile";
import { DetailSection } from "@/components/ui/detail-page";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { InstructionsIcon } from "@/components/shared/icons";
import { BackgroundWorkIcon, ChatIcon } from "@/components/shared/icons/canonical-icons";
import { systemPromptReceives } from "@/features/instructions/system-prompt-presentation";
import { modSystemPromptId } from "../../../../shared/system-prompts";
import type { CustomizeNavigation } from "../customize-navigation";
import { localizeModContribution } from "../../../../shared/mods/localize";
import { defineMessage, useIntl, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { sidebarModSectionId, type SidebarModSectionId } from "@/lib/sidebar-section-prefs";
import { useHiddenSidebarModSections } from "@/lib/use-workbench-profile-preferences";
import type {
  ModCommandContext,
  ModManifest,
  ModMessagePart,
  ModSystemPrompt,
  ModTheme,
  ModView,
  ModViewPlacement,
} from "../../../../shared/mods/manifest";
import type { ModNodexToolName } from "../../../../shared/mods/nodex-tools";
import type { ModDiagnosticMessage, ModDiagnostics } from "../../../../shared/mods/registry";

/** What each Nodex tool gives a Mod, as the person approves it. */
const NODEX_TOOL_ACCESS: Record<
  ModNodexToolName,
  { readonly title: MessageDescriptor; readonly detail: MessageDescriptor }
> = {
  get_usage_history: {
    title: defineMessage({
      id: "mods.contributions.usageHistory",
      defaultMessage: "Usage history",
    }),
    detail: defineMessage({
      id: "mods.contributions.usageHistoryDetail",
      defaultMessage: "Counts of your agents’ tokens, models and messages; no prompts or content",
    }),
  },
  write_text: {
    title: defineMessage({
      id: "mods.contributions.writeText",
      defaultMessage: "Text from your small model",
    }),
    detail: defineMessage({
      id: "mods.contributions.writeTextDetail",
      defaultMessage: "Uses your plan. What it writes about goes to that model",
    }),
  },
};

/** What a Mod does without a view: with messages to Agents, and while nothing of it is open. */
interface ModWork {
  readonly kind: "message" | "background";
  readonly key: string;
  readonly title: string;
  readonly detail: string;
}

/** The senders whose messages a Mod takes part in besides the person. */
function otherSendersLabel(from: ModMessagePart["from"], intl: IntlShape): string | null {
  const automations = from.includes("automations");
  const agents = from.includes("agents");
  if (!automations && !agents) return null;
  return intl.formatMessage(
    {
      id: "mods.contributions.otherSenders",
      defaultMessage:
        "{senders, select, automations {Also Automations’ messages} agents {Also other Agents’ messages} other {Also Automations’ and other Agents’ messages}}",
    },
    { senders: automations && agents ? "both" : automations ? "automations" : "agents" },
  );
}

/** The parts of a Mod that work on messages or in the background, one entry for each. */
function modWork(mod: ModManifest, intl: IntlShape): readonly ModWork[] {
  const { main, message, watch } = mod;
  const senders = message ? otherSendersLabel(message.from, intl) : null;
  const detail = (...parts: readonly (string | null)[]) => parts.filter(Boolean).join(" · ");
  const told = [
    watch?.includes("chats")
      ? intl.formatMessage({
          id: "mods.contributions.watchesChats",
          defaultMessage: "Is told when chats start, wait or finish",
        })
      : null,
    watch?.includes("pages")
      ? intl.formatMessage({
          id: "mods.contributions.watchesPages",
          defaultMessage: "Is told when Pages change",
        })
      : null,
  ];
  return [
    ...(message?.rewrite
      ? [
          {
            kind: "message" as const,
            key: "message:rewrite",
            title: intl.formatMessage({
              id: "mods.contributions.rewritesMessages",
              defaultMessage: "Changes the messages you send to Agents",
            }),
            detail: detail(senders),
          },
        ]
      : []),
    ...(message?.guard
      ? [
          {
            kind: "message" as const,
            key: "message:guard",
            title: intl.formatMessage(
              {
                id: "mods.contributions.hidesFromAgents",
                defaultMessage: "Hides from Agents: {labels}",
              },
              {
                labels: intl.formatList([...message.guard], {
                  type: "conjunction",
                  style: "narrow",
                }),
              },
            ),
            detail: detail(
              message.rewrite ? null : senders,
              intl.formatMessage({
                id: "mods.contributions.guardLimit",
                defaultMessage: "Does not cover files Agents read themselves",
              }),
            ),
          },
        ]
      : []),
    ...(main
      ? [
          {
            kind: "background" as const,
            key: "background:main",
            title: intl.formatMessage({
              id: "mods.contributions.runsInBackground",
              defaultMessage: "Runs in the background inside Nodex",
            }),
            detail: detail(
              ...told,
              intl.formatMessage({
                id: "mods.contributions.backgroundLimit",
                defaultMessage: "No access to your files or the network",
              }),
            ),
          },
        ]
      : []),
  ];
}

function modViewDetail(view: ModView, intl: IntlShape) {
  const placements = modPlacementsLabel(view.in, intl);
  // A view that the package holds in full starts nothing on this computer.
  return "server" in view
    ? placements
    : intl.formatMessage(
        { id: "mods.contributions.pageOnly", defaultMessage: "{placements} · Runs no program" },
        { placements },
      );
}

/** What a chat started with one of the Mod's system prompts receives. */
const modPromptReceives = (prompt: ModSystemPrompt, modName: string, intl: IntlShape) =>
  systemPromptReceives({ ...prompt, mod: { name: modName } }, intl);

/** Where a view opens, as a person reads it: "Rail · Beside Pages · .csv files". */
export function modPlacementsLabel(placements: readonly ModViewPlacement[], intl: IntlShape) {
  return placements
    .map((placement) => {
      if (placement === "rail")
        return intl.formatMessage({ id: "mods.contributions.inRail", defaultMessage: "Rail" });
      if (placement === "chat")
        return intl.formatMessage({
          id: "mods.contributions.besideChats",
          defaultMessage: "Beside chats",
        });
      if (placement === "page")
        return intl.formatMessage({
          id: "mods.contributions.besidePages",
          defaultMessage: "Beside Pages",
        });
      if (placement === "sidebar")
        return intl.formatMessage({
          id: "mods.contributions.inSidebar",
          defaultMessage: "Home sidebar",
        });
      return intl.formatMessage(
        { id: "mods.contributions.files", defaultMessage: "{extensions} files" },
        { extensions: intl.formatList(placement.files, { type: "conjunction", style: "narrow" }) },
      );
    })
    .join(" · ");
}

/** What a command receives when the person runs it. */
export function modCommandContextLabel(context: readonly ModCommandContext[], intl: IntlShape) {
  const parts = context.map((kind) =>
    kind === "page"
      ? intl.formatMessage({
          id: "mods.contributions.contextPage",
          defaultMessage: "the current Page",
        })
      : kind === "chat"
        ? intl.formatMessage({
            id: "mods.contributions.contextChat",
            defaultMessage: "the current chat",
          })
        : intl.formatMessage({
            id: "mods.contributions.contextProject",
            defaultMessage: "the current Project",
          }),
  );
  return parts.length === 0
    ? intl.formatMessage({
        id: "mods.contributions.commandPalette",
        defaultMessage: "Command palette",
      })
    : intl.formatMessage(
        {
          id: "mods.contributions.commandPaletteWithContext",
          defaultMessage: "Command palette · Uses {context}",
        },
        { context: intl.formatList(parts, { type: "conjunction" }) },
      );
}

/** The accent a theme sets, light then dark, as two overlapping dots. */
export function ModThemeSwatch({
  theme,
  size = "md",
}: {
  readonly theme: ModTheme;
  readonly size?: "sm" | "md";
}) {
  const dot = size === "sm" ? "size-3" : "size-4";
  return (
    <span aria-hidden className="flex shrink-0 items-center">
      <span
        className={`${dot} rounded-full border border-(--color-border)`}
        style={{ backgroundColor: theme.accent.light }}
      />
      <span
        className={`${dot} -ms-1.5 rounded-full border border-(--color-border)`}
        style={{ backgroundColor: theme.accent.dark ?? theme.accent.light }}
      />
    </span>
  );
}

const rowIcon = (glyph: ReactNode) => (
  <span className="flex size-8 shrink-0 items-center justify-center text-(--color-text-secondary)">
    {glyph}
  </span>
);

const DIAGNOSTIC_TITLES = {
  skipped: defineMessage({
    id: "mods.contributions.skipped",
    defaultMessage: "Nodex couldn’t use these parts",
  }),
  unknown: defineMessage({
    id: "mods.contributions.unknown",
    defaultMessage: "This version of Nodex ignores these parts",
  }),
  ran: defineMessage({
    id: "mods.contributions.ran",
    defaultMessage: "Problems since Nodex started",
  }),
};
type ModDiagnosticKind = keyof typeof DIAGNOSTIC_TITLES;
const diagnosticKind = ({ unknown, ran }: ModDiagnosticMessage): ModDiagnosticKind =>
  unknown ? "unknown" : ran ? "ran" : "skipped";

/**
 * What Nodex left out at its last read: parts with a mistake, or parts this version does not
 * have. Everything the section lists below works without them. Or what went wrong in use.
 */
function ModDiagnosticsTile({
  messages,
  kind,
}: {
  readonly messages: readonly ModDiagnosticMessage[];
  readonly kind: ModDiagnosticKind;
}) {
  const intl = useIntl();
  const shown = messages.filter((message) => diagnosticKind(message) === kind);
  if (shown.length === 0) return null;
  return (
    <CardTile
      iconContainerVariant="outline"
      icon={
        <WarningCircleIcon
          className={
            kind === "unknown" ? "text-(--color-text-secondary)" : "text-(--color-text-warning)"
          }
        />
      }
      title={intl.formatMessage(DIAGNOSTIC_TITLES[kind])}
      description={
        <ul className="flex flex-col gap-0.5">
          {shown.map(({ path, message }, index) => (
            <li key={index} className="min-w-0 wrap-anywhere">
              <code className="font-mono text-token-description-foreground">{path}</code> {message}
            </li>
          ))}
        </ul>
      }
      descriptionClassName="text-xs leading-4"
    />
  );
}

/** Takes a Mod's section out of Home and puts it back. */
function HomeSectionSwitch({ sectionId }: { readonly sectionId: SidebarModSectionId }) {
  const intl = useIntl();
  const { isHidden, setHidden } = useHiddenSidebarModSections();
  const label = intl.formatMessage({
    id: "mods.contributions.showInHome",
    defaultMessage: "Show in Home",
  });
  return (
    <NodexTooltip tooltipContent={label} side="top">
      <span className="flex items-center">
        <NodexSwitch
          ariaLabel={label}
          checked={!isHidden(sectionId)}
          onCheckedChange={(shown) => setHidden(sectionId, !shown)}
        />
      </span>
    </NodexTooltip>
  );
}

/**
 * "Adds to Nodex": the views, commands, system prompts and themes a Mod contributes, with where
 * each appears, and what it does with messages and in the background. Shown on a Mod's page before
 * what it gives Agents.
 */
export function ModContributionsSection({
  mod,
  name,
  diagnostics,
  runningId,
  navigation,
}: {
  readonly mod: ModManifest | null | undefined;
  /** What the person calls the Mod. */
  readonly name: string;
  readonly diagnostics?: ModDiagnostics | null;
  /** The plugin's id while it is installed and on, so its parts are there to show, hide or use. */
  readonly runningId?: string;
  readonly navigation: Pick<CustomizeNavigation, "openItem" | "onStartChat">;
}) {
  const intl = useIntl();
  const localizations = mod?.localizations;
  const messages = diagnostics?.messages ?? [];
  const work = mod ? modWork(mod, intl) : [];
  const count = mod
    ? mod.views.length +
      mod.commands.length +
      mod.systemPrompts.length +
      mod.themes.length +
      work.length
    : 0;
  const access = mod?.nodex ?? [];
  if (count === 0 && messages.length === 0 && access.length === 0) return null;
  return (
    <>
      <DetailSection
        title={intl.formatMessage({
          id: "mods.contributions.title",
          defaultMessage: "Adds to Nodex",
        })}
        count={count || undefined}
        inset={false}
      >
        <ModDiagnosticsTile messages={messages} kind="skipped" />
        <ModDiagnosticsTile messages={messages} kind="unknown" />
        <ModDiagnosticsTile messages={messages} kind="ran" />
        {work.map(({ key, kind, title, detail }) => (
          <CardTile
            key={key}
            iconContainerVariant="outline"
            icon={rowIcon(
              kind === "message" ? (
                <ChatIcon className="icon-sm" />
              ) : (
                <BackgroundWorkIcon className="icon-sm" />
              ),
            )}
            title={title}
            description={detail || undefined}
            descriptionClassName="text-xs leading-4"
          />
        ))}
        {mod?.views.map((view) => (
          <CardTile
            key={`view:${view.id}`}
            iconContainerVariant="outline"
            icon={rowIcon(<AppshotWindow16Glyph className="icon-sm" />)}
            title={localizeModContribution(localizations, intl.locale, "views", view)}
            description={modViewDetail(view, intl)}
            descriptionClassName="text-xs leading-4"
            actions={
              runningId && view.in.includes("sidebar") ? (
                <HomeSectionSwitch sectionId={sidebarModSectionId(runningId, view.id)} />
              ) : undefined
            }
          />
        ))}
        {mod?.commands.map((command) => (
          <CardTile
            key={`command:${command.id}`}
            iconContainerVariant="outline"
            icon={rowIcon(<Keyboard16Glyph className="icon-sm" />)}
            title={localizeModContribution(localizations, intl.locale, "commands", command)}
            description={modCommandContextLabel(command.context, intl)}
            descriptionClassName="text-xs leading-4"
          />
        ))}
        {mod?.systemPrompts.map((prompt) => {
          const systemPromptId = runningId && modSystemPromptId(runningId, prompt.id);
          const title = localizeModContribution(
            localizations,
            intl.locale,
            "systemPrompts",
            prompt,
          );
          return (
            <CardTile
              key={`system-prompt:${prompt.id}`}
              iconContainerVariant="outline"
              icon={rowIcon(<InstructionsIcon className="icon-sm" />)}
              title={title}
              description={intl.formatMessage(
                {
                  id: "systemPrompts.foundByName",
                  defaultMessage: "System prompt · {receives}",
                },
                { receives: modPromptReceives(prompt, name, intl) },
              )}
              descriptionClassName="text-xs leading-4"
              onClick={
                systemPromptId
                  ? () => navigation.openItem({ kind: "system_prompt", systemPromptId }, { title })
                  : undefined
              }
              actions={
                systemPromptId ? (
                  <ToolbarButton
                    color="outline"
                    onClick={(event) => {
                      event.stopPropagation();
                      navigation.onStartChat("", { systemPromptId });
                    }}
                  >
                    {intl.formatMessage({
                      id: "systemPrompts.startChat",
                      defaultMessage: "New chat",
                    })}
                  </ToolbarButton>
                ) : undefined
              }
            />
          );
        })}
        {mod?.themes.map((theme) => (
          <CardTile
            key={`theme:${theme.id}`}
            iconContainerVariant="outline"
            icon={rowIcon(<ModThemeSwatch theme={theme} />)}
            title={localizeModContribution(localizations, intl.locale, "themes", theme)}
            description={intl.formatMessage({
              id: "mods.contributions.accentTheme",
              defaultMessage: "Accent theme in Appearance",
            })}
            descriptionClassName="text-xs leading-4"
          />
        ))}
      </DetailSection>
      {access.length > 0 ? (
        <DetailSection
          title={intl.formatMessage({
            id: "mods.contributions.getsFromNodex",
            defaultMessage: "Gets from Nodex",
          })}
          inset={false}
        >
          {access.map((tool) => (
            <CardTile
              key={`nodex:${tool}`}
              iconContainerVariant="outline"
              icon={rowIcon(<ShieldCheckmark16Glyph className="icon-sm" />)}
              title={intl.formatMessage(NODEX_TOOL_ACCESS[tool].title)}
              description={intl.formatMessage(NODEX_TOOL_ACCESS[tool].detail)}
              descriptionClassName="text-xs leading-4"
            />
          ))}
        </DetailSection>
      ) : null}
    </>
  );
}

/** One contribution in the install review: "Outline — Rail · Beside Pages". */
interface ModContributionLine {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly swatch?: ModTheme;
  /** A system prompt's words, which the person can read before they answer. */
  readonly text?: string | null;
}

/** One line per contribution for the install review. */
export function modContributionLines(
  mod: ModManifest | null | undefined,
  name: string,
  intl: IntlShape,
): readonly ModContributionLine[] {
  if (!mod) return [];
  const { localizations } = mod;
  return [
    ...modWork(mod, intl),
    ...mod.views.map((view) => ({
      key: `view:${view.id}`,
      title: localizeModContribution(localizations, intl.locale, "views", view),
      detail: modViewDetail(view, intl),
    })),
    ...(mod.nodex ?? []).map((tool) => ({
      key: `nodex:${tool}`,
      title: intl.formatMessage(NODEX_TOOL_ACCESS[tool].title),
      detail: intl.formatMessage(NODEX_TOOL_ACCESS[tool].detail),
    })),
    ...mod.commands.map((command) => ({
      key: `command:${command.id}`,
      title: localizeModContribution(localizations, intl.locale, "commands", command),
      detail: modCommandContextLabel(command.context, intl),
    })),
    ...mod.systemPrompts.map((prompt) => ({
      key: `system-prompt:${prompt.id}`,
      title: localizeModContribution(localizations, intl.locale, "systemPrompts", prompt),
      detail: modPromptReceives(prompt, name, intl),
      text: prompt.text,
    })),
    ...mod.themes.map((theme) => ({
      key: `theme:${theme.id}`,
      title: localizeModContribution(localizations, intl.locale, "themes", theme),
      detail: intl.formatMessage({
        id: "mods.contributions.accentThemeShort",
        defaultMessage: "Accent theme",
      }),
      swatch: theme,
    })),
  ];
}
