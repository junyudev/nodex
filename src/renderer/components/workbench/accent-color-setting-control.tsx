import { presentAccentPresetLabel } from "./accent-color-presentation";
import { settingsMessages } from "./workbench-settings-search-catalog";
import { localizeModContribution, resolveModLocalization } from "../../../shared/mods/localize";
import { useIntl } from "@/lib/i18n";
import { useState } from "react";
import { HexColorPicker } from "react-colorful";

import {
  NodexDropdownColorDot,
  NodexOptionPicker,
  NodexSettingsDropdownTrigger,
} from "@/components/ui/dropdown";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import {
  CODEX_ACCENT_PRESETS,
  getCodexAccentStyle,
  normalizeCodexAccentColor,
  resolveEffectiveCodexAccent,
  type CodexAccentPreset,
} from "@/lib/codex-theme-variant";
import { useAppearanceAccent, useTheme } from "@/lib/use-theme";
import {
  findModTheme,
  modThemeAccent,
  modThemeChoiceKey,
  type ResolvedTheme,
} from "@/lib/theme-preferences";

function accentSwatch(name: CodexAccentPreset, variant: "light" | "dark"): string {
  if (name !== "default" && name !== "black") return `var(--brand-${name}-400)`;
  return getCodexAccentStyle(variant, { kind: "preset", name })[
    "--color-background-composer-primary"
  ];
}

function CustomAccentColorInput({
  color,
  label,
  onChange,
}: {
  color: string;
  label: string;
  onChange: (color: string) => void;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);

  const updateHex = (input: string) => {
    const value = `#${input
      .toUpperCase()
      .replace(/[^0-9A-F]/g, "")
      .slice(0, 6)}`;
    const valid = normalizeCodexAccentColor(value);
    if (valid === null) {
      setDraft(value);
      return;
    }
    setDraft(null);
    onChange(valid);
  };

  return (
    <NodexPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setDraft(null);
      }}
    >
      <div className="relative flex h-7 w-24 shrink-0 items-center gap-2 rounded-full border border-default px-2">
        <NodexPopoverTrigger>
          <button
            type="button"
            aria-label={intl.formatMessage(
              { id: "settings.appearance.choose", defaultMessage: "Choose {value}" },
              { value: label.toLowerCase() },
            )}
            className="size-3.5 shrink-0 cursor-interaction rounded-full border border-default outline-hidden focus-visible:ring-2 focus-visible:ring-token-focus-border"
            style={{ backgroundColor: color }}
          />
        </NodexPopoverTrigger>
        <input
          aria-label={label}
          className="min-w-0 flex-1 rounded-sm bg-transparent text-xs uppercase tabular-nums outline-hidden focus-visible:ring-2 focus-visible:ring-token-focus-border"
          spellCheck={false}
          type="text"
          value={(draft ?? color).toUpperCase()}
          onBlur={() => setDraft(null)}
          onChange={(event) => updateHex(event.currentTarget.value)}
        />
      </div>
      <NodexPopoverContent align="end" sideOffset={8} initialFocus={false} className="w-auto p-3">
        <HexColorPicker
          aria-label={intl.formatMessage(
            { id: "settings.appearance.choose", defaultMessage: "Choose {value}" },
            { value: label.toLowerCase() },
          )}
          className="h-34! w-34!"
          color={color}
          onChange={onChange}
        />
      </NodexPopoverContent>
    </NodexPopover>
  );
}

export function AccentColorSettingControl({ variant }: { variant?: ResolvedTheme }) {
  const intl = useIntl();
  const { resolved } = useTheme();
  const appearance = variant ?? resolved;
  const { accent, choice, themes, setAccent } = useAppearanceAccent(appearance);
  const chosenTheme = findModTheme(choice, themes);
  const effectiveAccent = resolveEffectiveCodexAccent(accent);
  const selectedColor =
    effectiveAccent.kind === "preset"
      ? accentSwatch(effectiveAccent.name, appearance)
      : effectiveAccent.color;
  const variantLabel =
    appearance === "light"
      ? intl.formatMessage(settingsMessages.appearanceLight)
      : intl.formatMessage(settingsMessages.appearanceDark);
  const value =
    choice.kind === "mod" && chosenTheme
      ? modThemeChoiceKey(choice)
      : accent.kind === "custom"
        ? "custom"
        : accent.name;
  const themeLabel = (theme: (typeof themes)[number]) => {
    const name =
      resolveModLocalization(theme.localizations, intl.locale, (entry) => entry.displayName) ??
      theme.pluginName;
    const title = localizeModContribution(theme.localizations, intl.locale, "themes", theme);
    return `${title} · ${name}`;
  };
  const label = chosenTheme
    ? themeLabel(chosenTheme)
    : accent.kind === "custom"
      ? intl.formatMessage(settingsMessages.appearanceCustom)
      : presentAccentPresetLabel(accent.name, appearance, intl);
  const chooseAccent = (next: string) => {
    if (next === "custom") {
      const color = getCodexAccentStyle(appearance, effectiveAccent)["--codex-base-accent"];
      setAccent({ kind: "custom", color });
      return;
    }
    const name = CODEX_ACCENT_PRESETS.find((preset) => preset === next);
    if (name !== undefined) {
      setAccent({ kind: "preset", name });
      return;
    }
    const theme = themes.find(
      ({ id, pluginId }) => modThemeChoiceKey({ kind: "mod", themeId: id, pluginId }) === next,
    );
    if (theme) setAccent({ kind: "mod", pluginId: theme.pluginId, themeId: theme.id });
  };
  const updateCustomAccent = (color: string) => setAccent({ kind: "custom", color });

  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <NodexOptionPicker
        search="none"
        align="end"
        contentWidth="menu"
        value={value}
        options={[
          ...CODEX_ACCENT_PRESETS.map((name) => ({
            value: name,
            label: presentAccentPresetLabel(name, appearance, intl),
            leftSlot: <NodexDropdownColorDot color={accentSwatch(name, appearance)} />,
          })),
          ...themes.map((theme) => ({
            value: modThemeChoiceKey({ kind: "mod", pluginId: theme.pluginId, themeId: theme.id }),
            label: themeLabel(theme),
            leftSlot: <NodexDropdownColorDot color={modThemeAccent(theme, appearance)} />,
          })),
          {
            value: "custom",
            label: intl.formatMessage(settingsMessages.appearanceCustom),
            leftSlot: (
              <NodexDropdownColorDot
                color={getCodexAccentStyle(appearance, effectiveAccent)["--codex-base-accent"]}
              />
            ),
          },
        ]}
        onValueChange={chooseAccent}
        triggerButton={
          <NodexSettingsDropdownTrigger
            aria-label={intl.formatMessage(
              {
                id: "settings.appearance.accentColor",
                defaultMessage: "{variantLabel} accent color",
              },
              { variantLabel: variantLabel },
            )}
            className="max-w-60 rounded-full"
            leadingVisual={<NodexDropdownColorDot color={selectedColor} />}
          >
            <span className="truncate">{label}</span>
          </NodexSettingsDropdownTrigger>
        }
      />
      {choice.kind === "custom" ? (
        <CustomAccentColorInput
          key={appearance}
          color={choice.color}
          label={intl.formatMessage(
            {
              id: "settings.appearance.customAccentColor",
              defaultMessage: "{variantLabel} custom accent color",
            },
            { variantLabel: variantLabel },
          )}
          onChange={updateCustomAccent}
        />
      ) : null}
    </div>
  );
}
