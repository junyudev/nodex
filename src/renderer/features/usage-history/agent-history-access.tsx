import { useIntl } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { NodexSwitch } from "@/components/ui/button";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexSettingsRow } from "@/components/ui/settings";
import { readAgentHistoryAccess, setAgentHistoryAccess } from "@/lib/agent-history-access";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { settingsMessages } from "@/components/workbench/workbench-settings-search-catalog";
import type { AgentHistoryAccess } from "../../../shared/usage-history";

interface AccessQuestion {
  readonly granted: boolean;
  /** The Mod that asked, or null when the person changes it themselves. */
  readonly modName: string | null;
  readonly settle: (access: AgentHistoryAccess) => void;
}

const currentAccess = async (): Promise<AgentHistoryAccess> => {
  const state = await readAgentHistoryAccess();
  return state.access;
};

/**
 * Agent history access changes only after the person confirms it in Nodex. `ask` resolves to the
 * access that holds afterwards, whatever the person chose.
 */
export function useAgentHistoryAccessQuestion(): {
  readonly ask: (granted: boolean, modName: string | null) => Promise<AgentHistoryAccess>;
  readonly dialog: ReactNode;
} {
  const intl = useIntl();
  const [question, setQuestion] = useState<AccessQuestion | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AccessQuestion | null>(null);

  // Whoever is still waiting hears the access that holds, even if the dialog goes away.
  useEffect(
    () => () => {
      const waiting = pending.current;
      pending.current = null;
      if (waiting) void currentAccess().then(waiting.settle, () => waiting.settle("unset"));
    },
    [],
  );

  // Stable, so a Mod view that holds it does not restart when the dialog opens.
  const ask = useCallback(
    (granted: boolean, modName: string | null) =>
      new Promise<AgentHistoryAccess>((resolve) => {
        const previous = pending.current;
        if (previous) void currentAccess().then(previous.settle, () => previous.settle("unset"));
        const next = { granted, modName, settle: resolve };
        pending.current = next;
        setQuestion(next);
      }),
    [],
  );

  const finish = (confirmed: boolean) => {
    const answering = pending.current;
    if (!answering) return;
    pending.current = null;
    setQuestion(null);
    if (!confirmed) {
      void currentAccess().then(answering.settle, () => answering.settle("unset"));
      return;
    }
    setBusy(true);
    void runWithCleanup(
      async () => answering.settle((await setAgentHistoryAccess(answering.granted)).access),
      {
        cleanup: () => setBusy(false),
        onError: () => void currentAccess().then(answering.settle, () => answering.settle("unset")),
      },
    );
  };

  const granting = question?.granted ?? true;
  const dialog = (
    <NodexDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) finish(false);
      }}
    >
      <NodexDialogContent size="compact">
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {granting
                ? intl.formatMessage({
                    id: "usageHistory.access.grantTitle",
                    defaultMessage: "Read your agent history?",
                  })
                : intl.formatMessage({
                    id: "usageHistory.access.withdrawTitle",
                    defaultMessage: "Stop reading history?",
                  })}
            </NodexDialogTitle>
            <NodexDialogDescription>
              {granting
                ? intl.formatMessage(
                    {
                      id: "usageHistory.access.grantDescription",
                      defaultMessage:
                        "{asker, select, none {} other {{asker} asks for your usage. }}Nodex reads your Claude Code and Codex history on this computer to count tokens, models and messages, and keeps only those counts. Nothing leaves this computer, and you can stop any time in Settings.",
                    },
                    { asker: question?.modName ?? "none" },
                  )
                : intl.formatMessage({
                    id: "usageHistory.access.withdrawDescription",
                    defaultMessage:
                      "Nodex forgets everything it counted. Any history your agents have since deleted cannot be counted again.",
                  })}
            </NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogFooter>
            <NodexDialogAction onClick={() => finish(false)}>
              {granting
                ? intl.formatMessage({
                    id: "usageHistory.access.notNow",
                    defaultMessage: "Not now",
                  })
                : intl.formatMessage({
                    id: "usageHistory.access.keepReading",
                    defaultMessage: "Keep reading",
                  })}
            </NodexDialogAction>
            <NodexDialogAction
              tone={granting ? "primary" : "danger"}
              disabled={busy}
              onClick={() => finish(true)}
            >
              {granting
                ? intl.formatMessage({
                    id: "usageHistory.access.readHistory",
                    defaultMessage: "Read my history",
                  })
                : intl.formatMessage({
                    id: "usageHistory.access.stopAndForget",
                    defaultMessage: "Stop and forget",
                  })}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
  return { ask, dialog };
}

/** Settings › General › Privacy: the grant's own home, whether or not Insights is on. */
export function AgentHistorySettingRow({ open }: { readonly open: boolean }) {
  const intl = useIntl();
  const [access, setAccess] = useState<AgentHistoryAccess | null>(null);
  const question = useAgentHistoryAccessQuestion();
  useEffect(() => {
    if (!open) return;
    let current = true;
    void currentAccess().then(
      (value) => {
        if (current) setAccess(value);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [open]);
  const label = intl.formatMessage(settingsMessages.generalAgentHistoryLabel);
  const change = (granted: boolean) => {
    // Allowing it here is the person's own choice; forgetting what was counted needs a second look.
    const next = granted
      ? setAgentHistoryAccess(true).then((state) => state.access)
      : question.ask(false, null);
    void next.then(setAccess, () => undefined);
  };
  return (
    <>
      <NodexSettingsRow
        label={label}
        description={intl.formatMessage(settingsMessages.generalAgentHistoryDescription)}
      >
        <NodexSwitch
          ariaLabel={label}
          checked={access === "granted"}
          disabled={access === null}
          onCheckedChange={change}
        />
      </NodexSettingsRow>
      {question.dialog}
    </>
  );
}
