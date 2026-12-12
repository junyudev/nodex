import { useIntl } from "@/lib/i18n";
import { agentSettingsTarget, useAgentSettingsNavigation } from "@/lib/agent-settings-navigation";
import type { Automation, AutomationFailure } from "@/lib/types";
import {
  automationFailureFix,
  formatAutomationFailureFix,
  type AutomationFailureFix,
} from "../../../shared/automation-failure";
import { useAutomationsNavigation, type AutomationsNavigation } from "./automations-navigation";

export interface AutomationFailureAction {
  readonly fix: AutomationFailureFix;
  readonly label: string;
  readonly perform: () => void;
}

interface FailureFixRoutes {
  readonly automation: Pick<Automation, "id" | "backendBinding">;
  readonly navigation: AutomationsNavigation | null;
  readonly openAgentSettings: ReturnType<typeof useAgentSettingsNavigation>;
  readonly sessionId: string | null;
  readonly onRunAgain: (() => void) | null;
}

/** How a fix is carried out here, or null when this surface can't carry it out. */
function performFix(fix: AutomationFailureFix, routes: FailureFixRoutes): (() => void) | null {
  const { automation, navigation, openAgentSettings, sessionId, onRunAgain } = routes;
  switch (fix) {
    case "choose_model":
      return navigation ? () => navigation.editTask(automation.id, "model") : null;
    case "edit_automation":
      return navigation ? () => navigation.editTask(automation.id) : null;
    case "open_agent_settings": {
      if (!openAgentSettings) return null;
      const target = agentSettingsTarget(automation.backendBinding);
      return () => openAgentSettings(target.kind, target.instanceId);
    }
    case "open_chat":
      return navigation && sessionId ? () => navigation.openRun(automation.id, sessionId) : null;
    case "retry":
      return onRunAgain;
    case "none":
      return null;
  }
}

/**
 * The one action that repairs a failure, wherever the failure shows: the Automation's banner,
 * a run in its history, or its Problem in the Inbox. Null when no action would help here, such
 * as opening a chat that never started.
 */
export function useAutomationFailureFix({
  automation,
  failure,
  sessionId = null,
  onRunAgain,
}: {
  readonly automation: Pick<Automation, "id" | "backendBinding"> | null;
  readonly failure: Pick<AutomationFailure, "code"> | null;
  /** The chat the failed run reached, for failures read in that chat. */
  readonly sessionId?: string | null;
  readonly onRunAgain: (() => void) | null;
}): AutomationFailureAction | null {
  const intl = useIntl();
  const navigation = useAutomationsNavigation();
  const openAgentSettings = useAgentSettingsNavigation();
  if (!automation || !failure) return null;
  const fix = automationFailureFix(failure);
  const perform = performFix(fix, {
    automation,
    navigation,
    openAgentSettings,
    sessionId,
    onRunAgain,
  });
  const label = formatAutomationFailureFix(intl, fix);
  return perform && label ? { fix, label, perform } : null;
}
