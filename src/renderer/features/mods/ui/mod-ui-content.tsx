import { Suspense, lazy, type CSSProperties } from "react";
import type { ModUiTone } from "../../../../shared/mods/ui/elements";
import type { ModUiNode } from "../../../../shared/mods/ui/tree";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ModUiChildren, type ModUiElementProps } from "./mod-ui-children";
import { ModUiPlaceContext, useModUiHost, useModUiPlace } from "./mod-ui-context";
import { ModUiGlyph } from "./mod-ui-glyph";

/** Layout, text and values: the elements that show something. */

const ModUiMarkdown = lazy(() => import("./mod-ui-markdown"));

const GAP = { none: 0, tight: 4, small: 8, medium: 16, large: 24 } as const;
const ALIGN = {
  stretch: "items-stretch",
  start: "items-start",
  center: "items-center",
  end: "items-end",
  baseline: "items-baseline",
} as const;
const JUSTIFY = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
} as const;
export const TONE_TEXT: Readonly<Record<ModUiTone, string>> = {
  default: "text-(--color-text)",
  secondary: "text-(--color-text-secondary)",
  tertiary: "text-(--color-text-tertiary)",
  info: "text-(--color-text-info)",
  success: "text-(--color-text-success)",
  warning: "text-(--color-text-warning)",
  danger: "text-(--color-text-danger)",
};
const TONE_FILL: Readonly<Record<ModUiTone, string>> = {
  default: "bg-text-info",
  secondary: "bg-(--color-text-secondary)",
  tertiary: "bg-(--color-text-tertiary)",
  info: "bg-text-info",
  success: "bg-(--color-text-success)",
  warning: "bg-(--color-text-warning)",
  danger: "bg-(--color-text-danger)",
};
const TONE_TINT: Readonly<Record<ModUiTone, string>> = {
  default: "bg-text/5 text-(--color-text)",
  secondary: "bg-text/5 text-(--color-text-secondary)",
  tertiary: "bg-text/5 text-(--color-text-tertiary)",
  info: "bg-(--color-background-info-surface) text-(--color-text-info)",
  success: "bg-(--color-background-success-surface) text-(--color-text-success)",
  warning: "bg-(--color-background-warning-surface) text-(--color-text-warning)",
  danger: "bg-(--color-background-danger-surface) text-(--color-text-danger)",
};

function Block({ nodes }: { readonly nodes: ModUiNode["children"] }) {
  return (
    <ModUiPlaceContext value="block">
      <ModUiChildren nodes={nodes} />
    </ModUiPlaceContext>
  );
}

export function Stack({ node, props }: ModUiElementProps<"Stack">) {
  return (
    <div
      className={cn("flex min-w-0 flex-col", ALIGN[props.align ?? "stretch"])}
      style={{ gap: GAP[props.gap ?? "small"] }}
    >
      <Block nodes={node.children} />
    </div>
  );
}

export function Row({ node, props }: ModUiElementProps<"Row">) {
  return (
    <div
      className={cn(
        // Fields and progress take the space the rest of the row leaves.
        "flex min-w-0 *:data-mod-grow:flex-1",
        ALIGN[props.align ?? "center"],
        JUSTIFY[props.justify ?? "start"],
        props.wrap && "flex-wrap",
      )}
      style={{ gap: GAP[props.gap ?? "small"] }}
    >
      <ModUiChildren nodes={node.children} />
    </div>
  );
}

const GRID_MIN_COLUMN_PX = 128;

export function Grid({ node, props }: ModUiElementProps<"Grid">) {
  const columns = Math.min(6, Math.max(1, Math.round(props.columns ?? 2)));
  const gap = GAP[props.gap ?? "small"];
  const column = `calc((100% - ${(columns - 1) * gap}px) / ${columns})`;
  return (
    <div
      className="grid min-w-0"
      style={{
        gap,
        // As many equal columns as fit, and never more than the view asked for.
        gridTemplateColumns: `repeat(auto-fill, minmax(max(min(100%, ${GRID_MIN_COLUMN_PX}px), ${column}), 1fr))`,
      }}
    >
      <Block nodes={node.children} />
    </div>
  );
}

export function Divider() {
  return <div role="separator" className="h-px w-full shrink-0 bg-(--color-border)" />;
}

const HEADING_CLASS = {
  1: "text-xl font-semibold tracking-tight text-(--color-text)",
  2: "text-lg font-semibold text-(--color-text)",
  3: "text-base font-medium text-(--color-text)",
} as const;
/** A section of Home has its title already, so headings inside it stay small. */
const SIDEBAR_HEADING_CLASS = {
  1: "text-base font-medium text-(--color-text)",
  2: "text-base font-medium text-(--color-text)",
  3: "text-sm font-medium text-(--color-text-secondary)",
} as const;

export function Heading({ node, props }: ModUiElementProps<"Heading">) {
  const inSidebar = useModUiHost().surface === "sidebar";
  const level = props.level === 1 || props.level === 3 ? props.level : 2;
  return (
    <div
      role="heading"
      aria-level={level + 1}
      className={cn(
        "min-w-0 text-balance wrap-anywhere",
        (inSidebar ? SIDEBAR_HEADING_CLASS : HEADING_CLASS)[level],
      )}
    >
      <ModUiPlaceContext value="text">
        <ModUiChildren nodes={node.children} />
      </ModUiPlaceContext>
    </div>
  );
}

const TEXT_SIZE = {
  small: "text-sm",
  medium: "text-base",
  large: "text-lg",
  display: "text-xl font-semibold tracking-tight",
} as const;
const TEXT_WEIGHT = { regular: "font-normal", medium: "font-medium", semibold: "font-semibold" };

export function Text({ node, props }: ModUiElementProps<"Text">) {
  const inside = useModUiPlace() === "text";
  const className = cn(
    // Text inside text keeps what it does not say itself.
    (props.size || !inside) && TEXT_SIZE[props.size ?? "medium"],
    props.weight && TEXT_WEIGHT[props.weight],
    (props.tone || !inside) && TONE_TEXT[props.tone ?? "default"],
    props.numeric && "tabular-nums",
  );
  const children = (
    <ModUiPlaceContext value="text">
      <ModUiChildren nodes={node.children} />
    </ModUiPlaceContext>
  );
  if (inside) return <span className={className}>{children}</span>;
  const clamp: CSSProperties | undefined =
    props.lines && props.lines > 1
      ? {
          display: "-webkit-box",
          WebkitBoxOrient: "vertical",
          WebkitLineClamp: Math.round(props.lines),
          overflow: "hidden",
        }
      : undefined;
  return (
    <div
      className={cn(
        "min-w-0",
        props.lines === 1 ? "truncate" : "whitespace-pre-line wrap-anywhere",
        className,
      )}
      style={clamp}
    >
      {children}
    </div>
  );
}

export function Link({ node, props }: ModUiElementProps<"Link">) {
  const { store, openLink } = useModUiHost();
  const { href } = props;
  const link = (
    <button
      type="button"
      className="inline w-fit cursor-interaction rounded-sm text-start text-token-text-link-foreground wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:outline-none"
      onClick={() => {
        if (store.emit(node, "onClick") === 0 && href) openLink(href);
      }}
    >
      <ModUiPlaceContext value="text">
        <ModUiChildren nodes={node.children} />
      </ModUiPlaceContext>
    </button>
  );
  // The address is the Mod's, so the person can read it before going there.
  return props.onClick || !href ? link : <NodexTooltip tooltipContent={href}>{link}</NodexTooltip>;
}

export function Markdown({ node }: ModUiElementProps<"Markdown">) {
  return (
    <Suspense fallback={null}>
      <ModUiMarkdown node={node} />
    </Suspense>
  );
}

export function Code({ node, props }: ModUiElementProps<"Code">) {
  return (
    <Suspense fallback={null}>
      <ModUiMarkdown node={node} code={props.language ?? ""} />
    </Suspense>
  );
}

export function Badge({ node, props }: ModUiElementProps<"Badge">) {
  return (
    <span
      className={cn(
        "inline-flex h-5 w-fit max-w-full shrink-0 items-center gap-1 rounded-full px-2 align-middle text-xs font-medium",
        TONE_TINT[props.tone ?? "default"],
      )}
    >
      {props.icon ? <ModUiGlyph icon={props.icon} className="size-3" /> : null}
      <span className="truncate">
        <ModUiChildren nodes={node.children} />
      </span>
    </span>
  );
}

export function Icon({ props }: ModUiElementProps<"Icon">) {
  const inside = useModUiPlace() === "text";
  if (!props.name) return null;
  return (
    <span
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
      className={cn(
        "inline-flex w-fit shrink-0 items-center justify-center",
        inside && "align-[-0.15em]",
        (props.tone || !inside) && TONE_TEXT[props.tone ?? "secondary"],
      )}
    >
      <ModUiGlyph icon={props.name} />
    </span>
  );
}

export function Image({ props }: ModUiElementProps<"Image">) {
  if (!props.src) return null;
  return (
    <img
      src={props.src}
      alt={props.alt ?? ""}
      draggable={false}
      className="max-w-full self-start rounded-lg object-contain"
      style={{ width: props.width, height: props.height }}
    />
  );
}

export function Progress({ props }: ModUiElementProps<"Progress">) {
  const { value, max = 100 } = props;
  const fraction =
    value === undefined || max <= 0 ? undefined : Math.min(1, Math.max(0, value / max));
  return (
    <div
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={fraction === undefined ? undefined : Math.round(fraction * 100)}
      data-mod-grow=""
      className={cn(
        "h-1 w-full min-w-8 shrink-0 overflow-hidden rounded-full",
        // Without a value the whole bar breathes, so it never looks like a fraction.
        fraction === undefined ? "animate-pulse opacity-60" : "bg-text/10",
      )}
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-300 ease-out",
          TONE_FILL[props.tone ?? "default"],
        )}
        style={{ width: `${(fraction ?? 1) * 100}%` }}
      />
    </div>
  );
}

export function Spinner({ props }: ModUiElementProps<"Spinner">) {
  return (
    <span
      role="status"
      className="inline-flex min-w-0 items-center gap-2 text-sm text-(--color-text-secondary)"
    >
      <ActivitySpinnerIcon className="icon-sm shrink-0" />
      {props.label ? <span className="truncate">{props.label}</span> : null}
    </span>
  );
}

export function Stat({ props }: ModUiElementProps<"Stat">) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="truncate text-sm text-(--color-text-secondary)">{props.label}</span>
      <span
        className={cn(
          "truncate text-lg font-semibold tabular-nums",
          TONE_TEXT[props.tone ?? "default"],
        )}
      >
        {props.value}
      </span>
      {props.detail ? (
        <span className="truncate text-xs text-(--color-text-tertiary)">{props.detail}</span>
      ) : null}
    </div>
  );
}
