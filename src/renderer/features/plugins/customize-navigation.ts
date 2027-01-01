import type { PluginRouteTarget } from "../../../shared/codex-plugin-management";

/**
 * An item a Customize page lists. Each opens as a surface of its own: beside the Customize Home,
 * or beside a chat. A title, when the opener knows it, names the tab until the item names itself.
 */
export type CustomizeItem =
  | { readonly kind: "instruction"; readonly instructionId: string }
  | { readonly kind: "system_prompt"; readonly systemPromptId: string }
  | {
      readonly kind: "instruction_file";
      readonly fileId: string;
      /** Presentation only; the inventory resolves the ID. */
      readonly path: string | null;
    }
  | { readonly kind: "skill"; readonly skillId: string; readonly manifestPath: string | null }
  | { readonly kind: "plugin"; readonly target: PluginRouteTarget }
  | {
      readonly kind: "agent_instructions";
      readonly agentId: string | null;
      /** Shows a chat started with this system prompt, or a standard one when absent. */
      readonly systemPromptId?: string;
    };

/** One identity per item, the same one its tab has, so lists can mark the item on screen. */
export function customizeItemKey(item: CustomizeItem): string {
  switch (item.kind) {
    case "instruction":
      return `instruction:${item.instructionId}`;
    case "system_prompt":
      return `system_prompt:${item.systemPromptId}`;
    case "instruction_file":
      return `instruction_file:${item.fileId}`;
    case "skill":
      return `skill:${item.skillId}`;
    case "plugin":
      return `plugin:${item.target.pluginId}`;
    case "agent_instructions":
      return `agent_instructions:${item.agentId ?? ""}:${item.systemPromptId ?? ""}`;
  }
}

/** Whether an item is the one whose tab is active beside the Home. */
export function isActiveCustomizeItem(
  navigation: CustomizeNavigation,
  item: CustomizeItem,
): boolean {
  return (
    navigation.activeItem !== null &&
    customizeItemKey(navigation.activeItem) === customizeItemKey(item)
  );
}

/** Where Customize reads from: the host, and the Project whose folders add files and skills. */
export interface CustomizeContext {
  readonly hostId: string;
  readonly projectId: string | null;
}

export interface CustomizeOpenOptions {
  /**
   * `preview` replaces the preview beside the Home until the person works in it; `durable`
   * opens a tab that stays. Beside a chat, items always open as tabs that stay.
   */
  readonly mode?: "preview" | "durable";
  /** Names the tab until the item's surface names itself. */
  readonly title?: string;
  /** Where the item reads from, when not from where the Home or chat it opens beside does. */
  readonly context?: CustomizeContext;
}

/** What Customize's sidebar, Home and item surfaces ask of the Workbench. */
export interface CustomizeNavigation {
  /** The page the Customize Home shows, or null while another destination is showing. */
  readonly path: string | null;
  /** The Project whose working directories scope plugin discovery, if any. */
  readonly projectId: string | null;
  /** Active Projects available for Nodex plugin activation in this Space. */
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** Shows another Customize page in the Home. */
  readonly onNavigate: (path: string, options?: { readonly replace?: boolean }) => void;
  /** Opens an item beside the Home, or beside the chat a surface is shown with. */
  readonly openItem: (item: CustomizeItem, options?: CustomizeOpenOptions) => void;
  /** The item whose tab is active beside the Home, which the Home's list and sidebar mark. */
  readonly activeItem: CustomizeItem | null;
  /**
   * Opens a new chat with an unsent draft, such as a plugin mention and a starter prompt, or with
   * a system prompt already chosen.
   */
  readonly onStartChat: (prompt: string, options?: { readonly systemPromptId?: string }) => void;
  /** Opens Settings › Plugins, or one installed plugin's settings there. */
  readonly onOpenSettings: (target?: PluginRouteTarget) => void;
  readonly onOpenAgentsSettings: () => void;
  /** Opens Settings › Hooks, where hooks are reviewed and trusted. */
  readonly onOpenHooksSettings: () => void;
}

/** What a Customize item's surface asks of the tab it is shown in. */
export interface CustomizeItemHost {
  readonly navigation: CustomizeNavigation;
  /** Closes this tab, as after the item is deleted. */
  readonly onClose: () => void;
  /** Shows another item in this tab, as after a rename or choosing another Agent. */
  readonly onRetarget: (item: CustomizeItem, options?: { readonly title?: string }) => void;
  /** Publishes the tab's title without returning a value to the caller's effect. */
  readonly onTitleChange: (title: string) => undefined;
  /** Keeps pending file writes reachable until they land, keyed by this tab. */
  readonly surfaceKey?: string;
}

/**
 * Opens a Customize item from anywhere outside Customize, such as the command palette: Customize
 * opens with the item's list as its Home and the item beside it.
 */
export type OpenCustomizeItem = (item: CustomizeItem, options?: CustomizeOpenOptions) => void;
