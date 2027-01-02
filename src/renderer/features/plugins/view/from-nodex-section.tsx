import { useIntl } from "@/lib/i18n";
import { useId, useState } from "react";

import { PlusLgIcon } from "@/components/shared/icons/customize-action-icons";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { resolveModLocalization } from "../../../../shared/mods/localize";
import type { AvailableNodexMod } from "../../../../shared/codex-plugin-management";
import type { CustomizeNavigation } from "../customize-navigation";
import { useAvailableNodexMods, type PluginContext } from "../plugin-management";
import { PluginGrid, PluginsSection } from "./plugin-grid";
import { PluginLogoTile } from "./plugin-logo";
import { usePluginRowActions } from "./use-plugin-row-actions";

/** A Mod that ships with Nodex, named and described in the display language. */
function nodexModLabels(mod: AvailableNodexMod, locale: string) {
  const localizations = mod.package.mod?.localizations;
  return {
    name:
      resolveModLocalization(localizations, locale, (entry) => entry.displayName) ??
      (mod.presentation.displayName?.trim() || mod.name),
    description:
      resolveModLocalization(localizations, locale, (entry) => entry.description) ??
      (mod.presentation.shortDescription?.trim() || mod.description),
  };
}

function NodexModCard({
  mod,
  onAdd,
}: {
  readonly mod: AvailableNodexMod;
  readonly onAdd: (name: string) => Promise<void>;
}) {
  const intl = useIntl();
  const titleId = useId();
  const [adding, setAdding] = useState(false);
  const { name, description } = nodexModLabels(mod, intl.locale);
  return (
    <div className="flex items-center gap-3 rounded-2xl p-2 text-base select-none">
      <PluginLogoTile
        source={{
          logoUrl: mod.presentation.logoUrl ?? null,
          logoDarkUrl: mod.presentation.logoUrlDark ?? null,
          name,
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <div id={titleId} className="truncate font-medium text-token-foreground">
          {name}
        </div>
        {description ? (
          <div className="truncate text-sm text-(--color-text-secondary)">{description}</div>
        ) : null}
      </div>
      <ToolbarButton
        aria-label={intl.formatMessage(
          { id: "mods.fromNodex.add", defaultMessage: "Add {name}" },
          { name },
        )}
        color="ghostActive"
        uniform
        loading={adding}
        onClick={() => {
          setAdding(true);
          void onAdd(name).finally(() => setAdding(false));
        }}
      >
        <PlusLgIcon />
      </ToolbarButton>
    </div>
  );
}

/**
 * Mods that ship with Nodex and that the person removed, ready to come back without a review.
 * Absent while every one of them is installed.
 */
export function FromNodexSection({
  context,
  navigation,
}: {
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const available = useAvailableNodexMods(context);
  const actions = usePluginRowActions(context, navigation);
  // A Mod hidden by a personal one of the same name comes back when that one leaves.
  const removed = (available.data ?? []).filter((mod) => mod.availability === "removed");
  if (removed.length === 0) return null;
  return (
    <PluginsSection
      id="from-nodex"
      title={intl.formatMessage({ id: "mods.fromNodex.title", defaultMessage: "From Nodex" })}
    >
      <PluginGrid>
        {removed.map((mod) => (
          <NodexModCard
            key={mod.pluginId}
            mod={mod}
            onAdd={(name) => actions.restoreFromNodex(mod.pluginId, name)}
          />
        ))}
      </PluginGrid>
    </PluginsSection>
  );
}
