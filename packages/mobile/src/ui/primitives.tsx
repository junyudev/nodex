import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
  type PressableProps,
  type TextInputProps,
  type TextProps,
  type ViewProps,
} from "react-native";

import { cn } from "./cn";
import { Icon, type IconColor, type IconName } from "./icons";
import { useColor } from "./tokens";

export const Txt = ({ className, ...props }: TextProps) => (
  <Text className={cn("text-base text-ink", className)} {...props} />
);

/**
 * A press target whose feedback is immediate; no fade. `pressedClassName` holds literal `active:`
 * classes, since the stylesheet only contains classes it can read in the source.
 */
export const Tap = ({
  className,
  pressedClassName = "active:opacity-70",
  ...props
}: Omit<PressableProps, "className"> & {
  readonly className?: string;
  readonly pressedClassName?: string;
}) => (
  <Pressable accessibilityRole="button" {...props} className={cn(className, pressedClassName)} />
);

export const MONOSPACE = Platform.OS === "ios" ? "ui-monospace" : "monospace";

/** Text whose columns mean something, such as a command or its output. */
export const Mono = ({ style, ...props }: TextProps) => (
  <Txt {...props} style={[{ fontFamily: MONOSPACE }, style]} />
);

export const lightTap = (): void => {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
};

/** Something large coming to rest, such as the menu opening. */
export const softTap = (): void => {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft);
};

export const IconButton = ({
  name,
  label,
  color = "ink-2",
  size = 20,
  className,
  ...props
}: Omit<PressableProps, "children" | "className"> & {
  readonly name: IconName;
  /** Also its accessible name. */
  readonly label: string;
  readonly color?: IconColor;
  readonly size?: number;
  readonly className?: string;
}) => (
  <Tap
    accessibilityLabel={label}
    hitSlop={6}
    className={cn("h-9 w-9 items-center justify-center rounded-full", className)}
    pressedClassName="active:bg-fill"
    {...props}
  >
    <Icon name={name} color={color} size={size} />
  </Tap>
);

/** A compact picker in the Composer or a sheet. Only the active choice has a fill. */
export const Chip = ({
  icon,
  label,
  selected = false,
  className,
  ...props
}: Omit<PressableProps, "children" | "className"> & {
  readonly icon?: IconName;
  readonly label: string;
  readonly selected?: boolean;
  readonly className?: string;
}) => (
  <Tap
    hitSlop={{ top: 5, bottom: 5 }}
    className={cn(
      "min-h-8 shrink flex-row items-center justify-center gap-1.5 rounded-[10px] border-[0.5px] px-2.5 py-1.5",
      selected ? "border-accent bg-accent-soft" : "border-outline",
      className,
    )}
    pressedClassName="active:bg-fill"
    {...props}
  >
    {icon ? <Icon name={icon} size={15} color={selected ? "accent" : "ink-2"} /> : null}
    <Txt
      className={cn("shrink text-[14px] font-medium leading-[18px]", selected && "text-accent")}
      numberOfLines={1}
    >
      {label}
    </Txt>
  </Tap>
);

export type ButtonTone = "primary" | "default" | "danger" | "accent" | "ghost";

const BUTTON_TONES = {
  primary: { box: "bg-ink", text: "text-surface", icon: "surface" },
  default: { box: "border-[0.5px] border-outline", text: "text-ink", icon: "ink" },
  danger: { box: "bg-danger-soft", text: "text-danger", icon: "danger" },
  accent: { box: "bg-accent-soft", text: "text-accent", icon: "accent" },
  ghost: { box: "px-2", text: "text-ink-2", icon: "ink-2" },
} as const satisfies Record<ButtonTone, { box: string; text: string; icon: IconColor }>;

export const Button = ({
  label,
  icon,
  tone = "default",
  compact,
  className,
  disabled,
  ...props
}: Omit<PressableProps, "children" | "className"> & {
  readonly label: string;
  readonly icon?: IconName;
  readonly tone?: ButtonTone;
  readonly compact?: boolean;
  readonly className?: string;
}) => {
  const colors = BUTTON_TONES[tone];
  return (
    <Tap
      disabled={disabled}
      hitSlop={compact ? { top: 3, bottom: 3 } : undefined}
      className={cn(
        "max-w-full flex-row items-center justify-center gap-1.5",
        compact ? "min-h-9 rounded-[10px] px-3 py-1.5" : "min-h-12 rounded-[14px] px-5 py-2",
        colors.box,
        disabled && "opacity-40",
        className,
      )}
      pressedClassName={
        tone === "default" || tone === "ghost" ? "active:bg-fill" : "active:opacity-70"
      }
      {...props}
    >
      {icon ? <Icon name={icon} size={compact ? 16 : 18} color={colors.icon} /> : null}
      <Txt
        className={cn(
          compact ? "text-[14px] leading-[19px]" : "text-base",
          "shrink text-center font-medium",
          colors.text,
        )}
      >
        {label}
      </Txt>
    </Tap>
  );
};

/** A row in a grouped list or a sheet. */
export const Row = ({
  icon,
  iconColor,
  leading,
  label,
  detail,
  trailing,
  tone,
  className,
  ...props
}: Omit<PressableProps, "children" | "className"> & {
  readonly icon?: IconName;
  /** A richer mark than an icon, such as a Space's avatar. */
  readonly leading?: ReactNode;
  readonly iconColor?: IconColor;
  readonly label: string;
  readonly detail?: string | null;
  readonly trailing?: ReactNode;
  readonly tone?: "danger";
  readonly className?: string;
}) => (
  <Tap
    className={cn("min-h-12 flex-row items-center gap-3 px-3.5 py-2.5", className)}
    pressedClassName="active:bg-fill"
    {...props}
  >
    {leading ??
      (icon ? (
        <Icon name={icon} color={iconColor ?? (tone === "danger" ? "danger" : "ink-2")} />
      ) : null)}
    <View className="flex-1">
      <Txt className={cn(tone === "danger" && "text-danger")} numberOfLines={1}>
        {label}
      </Txt>
      {detail ? (
        <Txt className="text-sm text-ink-3" numberOfLines={2}>
          {detail}
        </Txt>
      ) : null}
    </View>
    {trailing}
  </Tap>
);

/** One flat grouped surface for rows that belong together. */
export const RowGroup = ({ className, children, ...props }: ViewProps) => (
  <View
    className={cn("overflow-hidden rounded-2xl border-[0.5px] border-line", className)}
    {...props}
  >
    {children}
  </View>
);

export const SectionLabel = ({ children, className, ...props }: TextProps) => (
  <Txt className={cn("px-1 pb-2 text-xs font-semibold text-ink-2", className)} {...props}>
    {children}
  </Txt>
);

export const EmptyState = ({
  icon,
  title,
  detail,
}: {
  readonly icon: IconName;
  readonly title: string;
  readonly detail?: string;
}) => (
  <View className="flex-1 items-center justify-center gap-2 px-10 py-16">
    <Icon name={icon} size={26} color="ink-3" />
    <Txt className="text-center font-medium">{title}</Txt>
    {detail ? <Txt className="text-center text-sm text-ink-3">{detail}</Txt> : null}
  </View>
);

export const StatusDot = ({
  tone,
}: {
  readonly tone: "accent" | "warning" | "ink-3" | "danger";
}) => (
  <View
    className={cn(
      "h-2 w-2 rounded-full",
      tone === "accent" && "bg-accent",
      tone === "warning" && "bg-warning",
      tone === "danger" && "bg-danger",
      tone === "ink-3" && "bg-ink-3",
    )}
  />
);

/** Waiting, in the app's own ink rather than the platform's accent. */
export const Spinner = ({ size }: { readonly size?: "small" | "large" }) => (
  <ActivityIndicator color={useColor("ink-3")} {...(size ? { size } : {})} />
);

/**
 * A text input in the app's ink and accent, named by what it asks for. It always keeps its font's
 * natural line height: iOS sets an input's text and placeholder low in any taller line, out of line
 * with the controls beside them.
 */
export const Field = ({
  accessibilityLabel,
  placeholder,
  style,
  ...props
}: TextInputProps & { readonly accessibilityLabel: string }) => {
  const accent = useColor("accent");
  return (
    <TextInput
      accessibilityLabel={accessibilityLabel}
      cursorColor={accent}
      placeholder={placeholder ?? accessibilityLabel}
      placeholderTextColor={useColor("ink-3")}
      selectionColor={accent}
      style={[style, { lineHeight: undefined }]}
      {...props}
    />
  );
};
