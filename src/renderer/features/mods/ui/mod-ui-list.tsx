import { useState, type ReactNode } from "react";
import type { ModUiNode } from "../../../../shared/mods/ui/tree";
import { EmptyState } from "@/components/ui/empty-state";
import { NodexCheckbox } from "@/components/ui/settings";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  SidebarPaginatedItems,
  SidebarPaginatedRows,
} from "@/components/workbench/sidebar-paginated-items";
import { cn } from "@/lib/utils";
import { ModUiChildren, modUiNodesOf, type ModUiElementProps } from "./mod-ui-children";
import { ModUiPlaceContext, useModUiHost, useModUiValue } from "./mod-ui-context";
import { TONE_TEXT } from "./mod-ui-content";
import { ModUiGlyph } from "./mod-ui-glyph";

/** Rows of things, and what stands in for them while there are none. */

const SIDEBAR_FIRST_ROWS = 5;
const nodeKey = (node: ModUiNode) => String(node.id);

export function List({ node, props }: ModUiElementProps<"List">) {
  const { surface } = useModUiHost();
  const [extraPages, setExtraPages] = useState(0);
  const items = modUiNodesOf(node.children, "Item");
  if (surface !== "sidebar")
    return (
      <div role="list" aria-label={props.label} className="flex min-w-0 flex-col gap-px">
        <ModUiChildren nodes={items} />
      </div>
    );
  return (
    <div role="list" aria-label={props.label} className="flex min-w-0 flex-col">
      <SidebarPaginatedItems
        items={items}
        getKey={nodeKey}
        maxItems={SIDEBAR_FIRST_ROWS}
        extraPages={extraPages}
        onExtraPagesChange={setExtraPages}
        pagerClassName="flex items-center gap-1 py-0.5"
      >
        {({ visibleItems }, pager) => (
          <>
            <SidebarPaginatedRows>
              <ModUiChildren nodes={visibleItems} />
            </SidebarPaginatedRows>
            {pager}
          </>
        )}
      </SidebarPaginatedItems>
    </div>
  );
}

function ItemLead({ node, props }: ModUiElementProps<"Item">) {
  const [checked = false, change] = useModUiValue<boolean>(node, "checked", "onCheck");
  if (props.checked !== undefined)
    return (
      <NodexCheckbox
        ariaLabel={props.title}
        checked={checked}
        disabled={props.onCheck !== true}
        onCheckedChange={change}
      />
    );
  return props.icon ? (
    <ModUiGlyph icon={props.icon} className={TONE_TEXT[props.tone ?? "secondary"]} />
  ) : null;
}

export function Item({ node, props }: ModUiElementProps<"Item">) {
  const { store, surface, openLink } = useModUiHost();
  const inSidebar = surface === "sidebar";
  const { title, detail, href } = props;
  const opens = props.onClick === true || href !== undefined;
  const hasLead = props.checked !== undefined || props.icon !== undefined;
  const titleClass = cn(
    "min-w-0 text-start text-base",
    inSidebar ? "truncate" : "wrap-anywhere",
    props.checked
      ? "text-(--color-text-tertiary) line-through"
      : TONE_TEXT[props.tone ?? "default"],
  );
  const controls: ReactNode =
    node.children.length > 0 ? (
      <ModUiPlaceContext value="row">
        <ModUiChildren nodes={node.children} />
      </ModUiPlaceContext>
    ) : null;
  const titleText = opens ? (
    <button
      type="button"
      // The whole row is the target; the checkbox and the controls stay above it.
      className={cn(
        titleClass,
        "cursor-interaction outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-token-focus-border",
        inSidebar && "flex-1",
      )}
      onClick={() => {
        if (store.emit(node, "onClick") === 0 && href) openLink(href);
      }}
    >
      {title}
    </button>
  ) : (
    <span className={cn(titleClass, inSidebar && "flex-1")}>{title}</span>
  );
  return (
    <div
      role="listitem"
      aria-current={props.selected || undefined}
      className={cn(
        "group/mod-item relative -mx-2 flex min-w-0 items-center gap-2 rounded-lg px-2",
        inSidebar && "h-(--height-token-nav-row)",
        opens && "hover:bg-token-list-hover-background",
        props.selected && "bg-token-list-hover-background",
      )}
    >
      {hasLead ? (
        <span
          className={cn(
            "relative z-1 flex w-4 shrink-0 items-center justify-center",
            // Beside the first line of a title that wraps.
            inSidebar ? "h-4" : "h-8 self-start",
          )}
        >
          <ItemLead node={node} props={props} />
        </span>
      ) : null}
      <div
        className={cn(
          "flex min-w-0 flex-1",
          inSidebar ? "items-center gap-2" : "min-h-8 flex-col justify-center py-1.25",
        )}
      >
        {props.onClick || !href ? (
          titleText
        ) : (
          <NodexTooltip tooltipContent={href}>{titleText}</NodexTooltip>
        )}
        {detail ? (
          <span
            className={cn(
              "truncate text-sm",
              inSidebar
                ? "max-w-1/2 shrink-0 text-(--color-text-tertiary)"
                : "text-(--color-text-secondary)",
              inSidebar &&
                controls &&
                "group-focus-within/mod-item:hidden group-hover/mod-item:hidden",
            )}
          >
            {detail}
          </span>
        ) : null}
      </div>
      {controls ? (
        <div
          className={cn(
            "relative z-1 flex shrink-0 items-center gap-1",
            // Like every sidebar row, a row keeps its controls until the pointer is over it.
            inSidebar &&
              "sr-only group-focus-within/mod-item:not-sr-only group-hover/mod-item:not-sr-only has-[[aria-expanded=true]]:not-sr-only",
          )}
        >
          {controls}
        </div>
      ) : null}
    </div>
  );
}

export function Empty({ node, props }: ModUiElementProps<"Empty">) {
  const { surface } = useModUiHost();
  const actions = node.children.length > 0 ? <ModUiChildren nodes={node.children} /> : undefined;
  if (surface === "sidebar")
    return (
      <div className="flex min-w-0 flex-col items-start gap-1.5 py-1 text-sm">
        <span className="text-(--color-text-secondary)">{props.title}</span>
        {props.detail ? <span className="text-(--color-text-tertiary)">{props.detail}</span> : null}
        {actions}
      </div>
    );
  return (
    <EmptyState
      icon={props.icon ? <ModUiGlyph icon={props.icon} className="size-8" /> : undefined}
      title={props.title}
      description={props.detail}
      actions={actions}
    />
  );
}
