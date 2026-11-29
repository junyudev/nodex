import type { ReactNode } from "react";
import { AppshotWindow16Glyph, Keyboard16Glyph } from "@/components/shared/icons/outline-glyphs";
import { WarningCircleIcon } from "@/components/shared/icons/plugin-detail-icons";
import { CardTile } from "@/components/ui/card-tile";
import { DetailSection } from "@/components/ui/detail-page";
import { useIntl, type IntlShape } from "@/lib/i18n";
import type {
  ModCommandContext,
  ModManifest,
  ModTheme,
  ModViewPlacement,
} from "../../../../shared/mods/manifest";
import type { ModDiagnostics } from "../../../../shared/mods/registry";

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
      return intl.formatMessage(
        { id: "mods.contributions.files", defaultMessage: "{extensions} files" },
        { extensions: intl.formatList(placement.files, { type: "unit" }) },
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

/**
 * What Nodex left out at its last read: parts with a mistake, or parts this version does not
 * have. Everything the section lists below works without them.
 */
function ModDiagnosticsTile({
  messages,
  unknown,
}: {
  readonly messages: ModDiagnostics["messages"];
  readonly unknown: boolean;
}) {
  const intl = useIntl();
  const shown = messages.filter((message) => (message.unknown ?? false) === unknown);
  if (shown.length === 0) return null;
  return (
    <CardTile
      iconContainerVariant="outline"
      icon={
        <WarningCircleIcon
          className={unknown ? "text-(--color-text-secondary)" : "text-(--color-text-warning)"}
        />
      }
      title={
        unknown
          ? intl.formatMessage({
              id: "mods.contributions.unknown",
              defaultMessage: "This version of Nodex ignores these parts",
            })
          : intl.formatMessage({
              id: "mods.contributions.skipped",
              defaultMessage: "Nodex couldn’t read these parts",
            })
      }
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

/**
 * "Adds to Nodex": the views, commands and themes a Mod contributes, with where each appears.
 * Shown on a Mod's page before what it gives Agents.
 */
export function ModContributionsSection({
  mod,
  diagnostics,
}: {
  readonly mod: ModManifest | null | undefined;
  readonly diagnostics?: ModDiagnostics | null;
}) {
  const intl = useIntl();
  const messages = diagnostics?.messages ?? [];
  const count = (mod?.views.length ?? 0) + (mod?.commands.length ?? 0) + (mod?.themes.length ?? 0);
  if (count === 0 && messages.length === 0) return null;
  return (
    <DetailSection
      title={intl.formatMessage({
        id: "mods.contributions.title",
        defaultMessage: "Adds to Nodex",
      })}
      count={count || undefined}
      inset={false}
    >
      <ModDiagnosticsTile messages={messages} unknown={false} />
      <ModDiagnosticsTile messages={messages} unknown />
      {mod?.views.map((view) => (
        <CardTile
          key={`view:${view.id}`}
          iconContainerVariant="outline"
          icon={rowIcon(<AppshotWindow16Glyph className="icon-sm" />)}
          title={view.title}
          description={modPlacementsLabel(view.in, intl)}
          descriptionClassName="text-xs leading-4"
        />
      ))}
      {mod?.commands.map((command) => (
        <CardTile
          key={`command:${command.id}`}
          iconContainerVariant="outline"
          icon={rowIcon(<Keyboard16Glyph className="icon-sm" />)}
          title={command.title}
          description={modCommandContextLabel(command.context, intl)}
          descriptionClassName="text-xs leading-4"
        />
      ))}
      {mod?.themes.map((theme) => (
        <CardTile
          key={`theme:${theme.id}`}
          iconContainerVariant="outline"
          icon={rowIcon(<ModThemeSwatch theme={theme} />)}
          title={theme.title}
          description={intl.formatMessage({
            id: "mods.contributions.accentTheme",
            defaultMessage: "Accent theme in Appearance",
          })}
          descriptionClassName="text-xs leading-4"
        />
      ))}
    </DetailSection>
  );
}

/** One line per contribution for the install review: "Outline — Rail · Beside Pages". */
export function modContributionLines(mod: ModManifest | null | undefined, intl: IntlShape) {
  if (!mod) return [];
  return [
    ...mod.views.map((view) => ({
      key: `view:${view.id}`,
      title: view.title,
      detail: modPlacementsLabel(view.in, intl),
      swatch: null,
    })),
    ...mod.commands.map((command) => ({
      key: `command:${command.id}`,
      title: command.title,
      detail: modCommandContextLabel(command.context, intl),
      swatch: null,
    })),
    ...mod.themes.map((theme) => ({
      key: `theme:${theme.id}`,
      title: theme.title,
      detail: intl.formatMessage({
        id: "mods.contributions.accentThemeShort",
        defaultMessage: "Accent theme",
      }),
      swatch: theme,
    })),
  ];
}
