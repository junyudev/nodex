import { createContext, useContext, type ReactNode } from "react";
import type {
  PageAutomationRole,
  PageAutomationSuggestion,
  PageAutomationTarget,
} from "./page-automations";

/** Ways other surfaces reach Automations, provided by the workbench that owns its route. */
export interface AutomationsNavigation {
  /** Opens a task in Automations. */
  readonly openTask: (automationId: string) => void;
  /** Opens a task's editor, at its model when that is what needs changing. */
  readonly editTask: (automationId: string, field?: "model") => void;
  /** Opens one of a task's runs in its chat. */
  readonly openRun: (automationId: string, sessionId: string) => void;
  /** Opens a new task over the current surface, already pointed at a Page. */
  readonly createForPage: (page: PageAutomationTarget, role: PageAutomationRole) => void;
  /** Asks an Agent, in a new chat beside the Page, to draft a task the person then reviews. */
  readonly suggestForPage: (
    page: PageAutomationTarget,
    suggestion: PageAutomationSuggestion,
  ) => void;
}

const AutomationsNavigationContext = createContext<AutomationsNavigation | null>(null);

export function AutomationsNavigationProvider({
  value,
  children,
}: {
  readonly value: AutomationsNavigation;
  readonly children: ReactNode;
}) {
  return (
    <AutomationsNavigationContext.Provider value={value}>
      {children}
    </AutomationsNavigationContext.Provider>
  );
}

/** Null outside a workbench, where a surface offers no way into Automations. */
export function useAutomationsNavigation(): AutomationsNavigation | null {
  return useContext(AutomationsNavigationContext);
}
