import { useModReview } from "./mod-review-dialog";
import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { toast } from "@/components/ui/toast";
import type { CustomizeNavigation } from "../customize-navigation";
import { pluginMutationSucceeded } from "../model/mutation-result";
import { beginPluginAction, showPluginAppsOnboarding } from "../model/install-sessions";
import { developingModFolder, pluginDisplayName } from "../model/plugin-labels";
import { markdownLink } from "../model/skill-model";
import { usePluginManagement, type PluginContext, type PluginRow } from "../plugin-management";

/** The first non-blank starter prompt a plugin offers. */
export function firstDefaultPrompt(row: Pick<PluginRow, "summary">): string | null {
  for (const prompt of row.summary.interface?.defaultPrompt ?? []) {
    const trimmed = prompt.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

/** An unsent draft that mentions the plugin, then the starter prompt. */
export function tryPluginPrompt(row: PluginRow, prompt: string | null): string {
  return `${markdownLink(`@${pluginDisplayName(row)}`, `plugin://${row.nativeId}`)} ${prompt?.trim() ?? ""}`;
}

export const pluginTurnLabel = (enabled: boolean, intl: IntlShape = getIntl()) =>
  enabled
    ? intl.formatMessage({ id: "mods.actions.turnOff", defaultMessage: "Turn off" })
    : intl.formatMessage({ id: "mods.actions.turnOn", defaultMessage: "Turn on" });

/** Install, uninstall, enable, Try now and update one plugin, with the outcome toasts. */
export function usePluginRowActions(
  context: PluginContext,
  navigation: Pick<CustomizeNavigation, "onStartChat">,
) {
  const intl = useIntl();
  const management = usePluginManagement(context);
  const review = useModReview();

  const tryNow = (row: PluginRow, prompt = firstDefaultPrompt(row)) =>
    navigation.onStartChat(tryPluginPrompt(row, prompt));

  /**
   * Installs a plugin. True when it is ready to use; false when installing failed or its apps
   * are being offered for connection first, where Try now uses `prompt`.
   */
  const install = async (row: PluginRow, prompt?: string | null) => {
    const name = pluginDisplayName(row, intl.locale);
    const end = beginPluginAction(row.stableIdentity, "installing");
    return runWithCleanup(
      async () => {
        const result = await management.install({
          ...row.selector,
          installAttemptId: crypto.randomUUID(),
        });
        if (pluginMutationSucceeded(result)) {
          if (result.refreshFailures.includes("skills")) {
            toast.warning(
              intl.formatMessage(
                {
                  id: "plugins.usePluginRowActions.installRefreshFailed",
                  defaultMessage:
                    "Installed {name}, but its skills couldn't refresh. Reload skills before starting a new chat",
                },
                { name },
              ),
            );
          } else if (result.refreshFailures.includes("plugins")) {
            toast.warning(
              intl.formatMessage(
                {
                  id: "plugins.usePluginRowActions.installedListRefreshFailed",
                  defaultMessage: "Installed {name}, but failed to refresh the Mod list",
                },
                { name },
              ),
            );
          } else if (
            result.value.authPolicy !== "ON_USE" &&
            result.value.appsNeedingAuth.length > 0
          ) {
            showPluginAppsOnboarding({ row, apps: result.value.appsNeedingAuth, prompt });
            return false;
          } else {
            toast.success(`${name} Mod installed`, {
              action: {
                label: intl.formatMessage({
                  id: "plugins.usePluginRowActions.tryNow",
                  defaultMessage: "Try now",
                }),
                onClick: () => tryNow(row),
              },
            });
          }
          return true;
        }
        toast.danger(
          intl.formatMessage({
            id: "plugins.usePluginRowActions.installFailed",
            defaultMessage: "Failed to install Mod",
          }),
          { description: result.error.message },
        );
        return false;
      },
      {
        onError: () => {
          toast.danger(
            intl.formatMessage({
              id: "plugins.usePluginRowActions.installFailed",
              defaultMessage: "Failed to install Mod",
            }),
          );
          return false;
        },
        cleanup: () => {
          end();
        },
      },
    );
  };

  /** Adds a Mod that ships with Nodex back, after the person removed it. */
  const restoreFromNodex = async (pluginId: string, name: string) => {
    const result = await management.installFromNodex({ pluginId });
    if (pluginMutationSucceeded(result)) {
      toast.success(
        intl.formatMessage({ id: "mods.restore.done", defaultMessage: "{name} is back" }, { name }),
      );
      return;
    }
    toast.danger(
      intl.formatMessage(
        { id: "mods.restore.failed", defaultMessage: "Couldn’t add {name} back" },
        { name },
      ),
    );
  };

  /** Resolves to whether the Mod is gone, so a page showing it can step back. */
  const uninstall = async (row: PluginRow): Promise<boolean> => {
    const name = pluginDisplayName(row, intl.locale);
    const end = beginPluginAction(row.stableIdentity, "uninstalling");
    return runWithCleanup(
      async () => {
        const result = await management.uninstall({
          pluginId: row.nativeId,
          ...(row.origin && { expectedSource: row.origin.kind }),
        });
        if (pluginMutationSucceeded(result)) {
          if (result.refreshFailures.includes("skills")) {
            toast.warning(
              intl.formatMessage({
                id: "plugins.usePluginRowActions.refreshFailed",
                defaultMessage:
                  "Mod changed, but skills couldn't refresh. Reload skills before starting a new chat",
              }),
            );
          } else if (row.origin?.kind === "bundled") {
            // A Mod that ships with Nodex can come straight back, so the toast offers it.
            toast.success(
              intl.formatMessage(
                { id: "mods.uninstall.bundledDone", defaultMessage: "{name} uninstalled" },
                { name },
              ),
              {
                description: intl.formatMessage({
                  id: "mods.uninstall.bundledHint",
                  defaultMessage: "Add it back any time from Mods.",
                }),
                action: {
                  label: intl.formatMessage({ id: "mods.uninstall.undo", defaultMessage: "Undo" }),
                  onClick: () => void restoreFromNodex(row.nativeId, name),
                },
              },
            );
          } else {
            toast.success(`${name} Mod uninstalled`);
          }
          return true;
        }
        toast.danger(
          intl.formatMessage({
            id: "plugins.usePluginRowActions.uninstallFailed",
            defaultMessage: "Failed to uninstall Mod",
          }),
        );
        return false;
      },
      {
        onError: () => {
          toast.danger(
            intl.formatMessage({
              id: "plugins.usePluginRowActions.uninstallFailed",
              defaultMessage: "Failed to uninstall Mod",
            }),
          );
          return false;
        },
        cleanup: () => {
          end();
        },
      },
    );
  };

  const setEnabled = async (row: PluginRow, enabled: boolean) => {
    const name = pluginDisplayName(row, intl.locale);
    return runWithCleanup(
      async () => {
        const result = await management.setPluginEnabled({ pluginId: row.nativeId, enabled });
        if (pluginMutationSucceeded(result)) {
          if (result.refreshFailures.includes("skills")) {
            toast.warning(
              intl.formatMessage({
                id: "plugins.usePluginRowActions.refreshFailed",
                defaultMessage:
                  "Mod changed, but skills couldn't refresh. Reload skills before starting a new chat",
              }),
            );
          } else {
            toast.success(
              enabled
                ? intl.formatMessage(
                    {
                      id: "plugins.usePluginRowActions.pluginEnabled",
                      defaultMessage: "{name} Mod enabled",
                    },
                    { name },
                  )
                : intl.formatMessage(
                    {
                      id: "plugins.usePluginRowActions.pluginDisabled",
                      defaultMessage: "{name} Mod disabled",
                    },
                    { name },
                  ),
            );
          }
          return true;
        }
        toast.danger(
          intl.formatMessage({
            id: "plugins.usePluginRowActions.updateFailed",
            defaultMessage: "Failed to update Mod",
          }),
        );
        return false;
      },
      {
        onError: () => {
          toast.danger(
            intl.formatMessage({
              id: "plugins.usePluginRowActions.updateFailed",
              defaultMessage: "Failed to update Mod",
            }),
          );
          return false;
        },
      },
    );
  };

  /** Checks a Mod's folder or repository again; changed content opens a new review. */
  const update = (row: PluginRow) => review({ kind: "update", row });
  /** Turns a Developing Mod into a Mod installed from its folder, after a review. */
  const keep = (row: PluginRow) => {
    const folder = developingModFolder(row);
    if (folder != null) review({ kind: "keep", folder });
  };

  return { install, uninstall, setEnabled, tryNow, update, keep, restoreFromNodex };
}
