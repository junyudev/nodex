import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { modUiText } from "../../../../shared/mods/ui/tree";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { NodexButton, NodexSwitch } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
  NodexOptionPicker,
  NodexSettingsDropdownTrigger,
} from "@/components/ui/dropdown";
import { Input as NodexInput, Textarea } from "@/components/ui/input";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import { NodexCheckbox } from "@/components/ui/settings";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { modUiNodesOf, type ModUiElementProps } from "./mod-ui-children";
import { useModUiHost, useModUiPlace, useModUiValue } from "./mod-ui-context";
import { ModUiGlyph } from "./mod-ui-glyph";

/** The elements a person acts on. */

const BUTTON_VARIANT = {
  primary: "primary",
  secondary: "secondary",
  plain: "ghostSecondary",
  danger: "destructive",
} as const;

export function Button({ node, props }: ModUiElementProps<"Button">) {
  const { store } = useModUiHost();
  const inRow = useModUiPlace() === "row";
  const label = modUiText(node.children);
  const iconOnly = label === "" && props.icon !== undefined;
  const button = (
    <NodexButton
      variant={BUTTON_VARIANT[props.look ?? (iconOnly || inRow ? "plain" : "secondary")]}
      size={iconOnly ? "icon-xs" : inRow ? "xs" : "toolbar"}
      // As wide as its label, also where a Stack stretches what is in it.
      className={iconOnly ? undefined : "w-fit"}
      disabled={props.disabled || props.busy}
      aria-label={iconOnly ? props.label : undefined}
      aria-busy={props.busy || undefined}
      onClick={() => store.emit(node, "onClick")}
    >
      {props.busy ? (
        <ActivitySpinnerIcon className="size-3.5" />
      ) : props.icon ? (
        <ModUiGlyph icon={props.icon} className={iconOnly ? undefined : "size-3.5"} />
      ) : null}
      {label || (iconOnly ? null : props.label)}
    </NodexButton>
  );
  return iconOnly && props.label ? (
    <NodexTooltip tooltipContent={props.label}>{button}</NodexTooltip>
  ) : (
    button
  );
}

export function Menu({ node, props }: ModUiElementProps<"Menu">) {
  const { store, openLink } = useModUiHost();
  const items = modUiNodesOf(node.children, "MenuItem", "MenuDivider");
  return (
    <NodexDropdownMenu
      align="end"
      contentWidth="menu"
      disabled={props.disabled}
      triggerTooltipContent={props.label}
      triggerButton={
        <NodexButton variant="ghostSecondary" size="icon-xs" aria-label={props.label}>
          <ModUiGlyph icon={props.icon ?? "more"} />
        </NodexButton>
      }
    >
      {items.map((item) => {
        if (item.type === "MenuDivider") return <NodexDropdownSeparator key={item.id} />;
        const { icon, href, checked, danger, disabled } =
          item.props as ModUiElementProps<"MenuItem">["props"];
        return (
          <NodexDropdownItem
            key={item.id}
            disabled={disabled}
            tone={danger ? "danger" : "default"}
            leftSlot={icon ? <ModUiGlyph icon={icon} /> : undefined}
            rightSlot={checked ? <NodexDropdownSelectedIcon /> : undefined}
            tooltipText={item.props.onClick ? undefined : href}
            onSelect={() => {
              if (store.emit(item, "onClick") === 0 && href) openLink(href);
            }}
          >
            {modUiText(item.children)}
          </NodexDropdownItem>
        );
      })}
    </NodexDropdownMenu>
  );
}

/** A Menu draws its own items, so one outside a Menu has nowhere to go. */
export const MenuItem = () => null;
export const MenuDivider = () => null;

/** A control with its name above it, or only for screen readers. */
function Field({
  label,
  hideLabel,
  id,
  children,
}: {
  readonly label: string | undefined;
  readonly hideLabel: boolean | undefined;
  readonly id: string;
  readonly children: ReactNode;
}) {
  if (hideLabel) return children;
  return (
    <div data-mod-grow="" className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="truncate text-sm text-(--color-text-secondary)">
        {label}
      </label>
      {children}
    </div>
  );
}

export function Input({ node, props }: ModUiElementProps<"Input">) {
  const { store } = useModUiHost();
  const id = useId();
  const [value = "", change] = useModUiValue<string>(node, "value");
  // Replacing the text during a composition would end it.
  const [composing, setComposing] = useState<string | null>(null);
  // A field the view opened with leaves the keyboard where the person has it.
  const [takesFocus] = useState(() => props.autoFocus === true && store.settled);
  const field = {
    id,
    "data-mod-grow": "",
    "aria-label": props.hideLabel ? props.label : undefined,
    placeholder: props.placeholder,
    disabled: props.disabled,
    readOnly: props.onChange !== true && props.value !== undefined,
    autoFocus: takesFocus,
    value: composing ?? value,
    onChange: ({ currentTarget }: { currentTarget: { value: string } }) => {
      if (composing !== null) setComposing(currentTarget.value);
      change(currentTarget.value);
    },
    onCompositionStart: () => setComposing(value),
    onCompositionEnd: () => setComposing(null),
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing || event.shiftKey) return;
      if (props.multiline && !event.metaKey && !event.ctrlKey) return;
      if (props.onSubmit !== true) return;
      event.preventDefault();
      store.emit(node, "onSubmit", event.currentTarget.value);
    },
  };
  return (
    <Field label={props.label} hideLabel={props.hideLabel} id={id}>
      {props.multiline ? (
        <Textarea {...field} variant="settings" rows={3} className="min-w-0 text-sm" />
      ) : (
        <NodexInput
          {...field}
          variant="settings"
          type={props.type ?? "text"}
          className="h-7 min-w-0 px-2 py-0 text-sm"
        />
      )}
    </Field>
  );
}

export function Select({ node, props }: ModUiElementProps<"Select">) {
  const id = useId();
  const [value = "", change] = useModUiValue<string>(node, "value");
  const options = props.options ?? [];
  const chosen = options.find((option) => option.value === value);
  return (
    <Field label={props.label} hideLabel={props.hideLabel} id={id}>
      <NodexOptionPicker
        value={value}
        onValueChange={change}
        disabled={props.disabled}
        align="end"
        search={options.length > 12 ? "filter" : "none"}
        options={options.map(({ icon, ...option }) => ({
          ...option,
          ...(icon && { leftSlot: <ModUiGlyph icon={icon as never} /> }),
        }))}
        triggerButton={
          <NodexSettingsDropdownTrigger
            id={id}
            aria-label={props.hideLabel ? `${props.label}: ${chosen?.label ?? ""}` : undefined}
            className="max-w-full shrink-0"
            muted={!chosen}
          >
            <span className="truncate">{chosen?.label ?? props.placeholder ?? props.label}</span>
          </NodexSettingsDropdownTrigger>
        }
      />
    </Field>
  );
}

export function Switch({ node, props }: ModUiElementProps<"Switch">) {
  const [checked = false, change] = useModUiValue<boolean>(node, "checked");
  const control = (
    <NodexSwitch
      ariaLabel={props.label}
      checked={checked}
      disabled={props.disabled}
      onCheckedChange={change}
    />
  );
  if (props.hideLabel) return control;
  return (
    <div className="flex min-w-0 items-center justify-between gap-4">
      <div className="flex min-w-0 flex-col">
        <span className="text-base text-(--color-text)">{props.label}</span>
        {props.detail ? (
          <span className="text-sm text-(--color-text-secondary)">{props.detail}</span>
        ) : null}
      </div>
      {control}
    </div>
  );
}

export function Checkbox({ node, props }: ModUiElementProps<"Checkbox">) {
  const id = useId();
  const [checked = false, change] = useModUiValue<boolean>(node, "checked");
  const control = (
    <NodexCheckbox
      id={id}
      ariaLabel={props.hideLabel ? props.label : undefined}
      checked={checked}
      disabled={props.disabled}
      onCheckedChange={change}
    />
  );
  if (props.hideLabel) return control;
  return (
    <div className="flex min-w-0 items-start gap-2 text-base">
      <span className="flex h-lh shrink-0 items-center">{control}</span>
      <label
        htmlFor={id}
        className={cn("min-w-0 wrap-anywhere text-(--color-text)", props.disabled && "opacity-50")}
      >
        {props.label}
      </label>
    </div>
  );
}

export function Tabs({ node, props }: ModUiElementProps<"Tabs">) {
  const [value = "", change] = useModUiValue<string>(node, "value");
  return (
    <NodexSegmentedControl
      ariaLabel={props.label ?? ""}
      value={value}
      onChange={change}
      options={(props.options ?? []).map(({ value, label }) => ({ value, label }))}
    />
  );
}
