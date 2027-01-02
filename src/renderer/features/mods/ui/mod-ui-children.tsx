import { createContext, memo, useContext, type ComponentType } from "react";
import type { ModUiDrawnProps, ModUiElementName } from "../../../../shared/mods/ui/elements";
import type { ModUiNode } from "../../../../shared/mods/ui/tree";
import { ModUiPlaceContext } from "./mod-ui-context";

export type ModUiElementProps<Name extends ModUiElementName> = {
  readonly node: ModUiNode;
  readonly props: ModUiDrawnProps<Name>;
};
export type ModUiComponents = {
  readonly [Name in ModUiElementName]: ComponentType<ModUiElementProps<Name>>;
};

/** The element components, which draw their children through here. */
export const ModUiComponentsContext = createContext<ModUiComponents | null>(null);

/** The title or tabs a view begins with. Its actions stand on the same line. */
export const ModUiLeadContext = createContext<number | null>(null);
/** The contents of a view's Actions. */
export const ModUiActionsContext = createContext<readonly ModUiNode["children"][number][]>([]);

const LEADS: ReadonlySet<ModUiNode["type"]> = new Set(["Heading", "Tabs", "Text"]);
const WRAPPERS: ReadonlySet<ModUiNode["type"]> = new Set(["Stack", "Group"]);

export function modUiLead(nodes: ModUiNode["children"]): number | null {
  const first = nodes.find((node) => typeof node === "string" || node.type !== "Actions");
  if (!first || typeof first === "string") return null;
  if (WRAPPERS.has(first.type)) return modUiLead(first.children);
  return LEADS.has(first.type) ? first.id : null;
}

export function ModUiActions() {
  return (
    <ModUiPlaceContext value="row">
      <ModUiChildren nodes={useContext(ModUiActionsContext)} />
    </ModUiPlaceContext>
  );
}

/** Draws one node again only when it, or something inside it, changed. */
const ModUiElement = memo(function ModUiElement({ node }: { readonly node: ModUiNode }) {
  const components = useContext(ModUiComponentsContext);
  const isLead = useContext(ModUiLeadContext) === node.id;
  if (!components || node.type === "Group") return <ModUiChildren nodes={node.children} />;
  // The tree reader checked the props against this element's entry in the table.
  const Element = components[node.type] as ComponentType<{
    readonly node: ModUiNode;
    readonly props: ModUiNode["props"];
  }>;
  const element = <Element node={node} props={node.props} />;
  if (!isLead) return element;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0 flex-1">{element}</div>
      <div className="flex shrink-0 items-center gap-1">
        <ModUiActions />
      </div>
    </div>
  );
});

export function ModUiChildren({ nodes }: { readonly nodes: ModUiNode["children"] }) {
  return nodes.map((node) =>
    typeof node === "string" ? node : <ModUiElement key={`${node.type}:${node.id}`} node={node} />,
  );
}

/** The nodes of one type directly inside an element, seen through elements Nodex does not know. */
export function modUiNodesOf(
  nodes: ModUiNode["children"],
  ...types: readonly ModUiElementName[]
): readonly ModUiNode[] {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    if (node.type === "Group") return modUiNodesOf(node.children, ...types);
    return types.includes(node.type) ? [node] : [];
  });
}
