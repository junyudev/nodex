import type { ChatState } from "@nodex/mobile-protocol";
import { useEffect } from "react";

import { useAgentCatalog, useHosts } from "../../runtime";
import { composerDraftKey, useHomeState } from "../home/home-state";
import {
  chatAgentChange,
  modelLabel,
  nextChatAgent,
  offeredEfforts,
  outstandingPick,
  pickChatModel,
  sameModel,
  type AgentModelChoice,
} from "./agent-choice";

/**
 * What an open chat runs on: the model and effort its host reports, until the person picks others
 * here. A pick rides on their next messages and lets go once the host runs at it, so the chat
 * follows a later change made on the desktop.
 */
export const useChatAgent = (sessionId: string, state: ChatState | null) => {
  const { activeHostId } = useHosts();
  const { catalog, loading } = useAgentCatalog();
  const key = composerDraftKey(activeHostId, `chat:${sessionId}`);
  const pick = useHomeState((home) => home.chatAgents[key] ?? null);
  const setChatAgent = useHomeState((home) => home.setChatAgent);
  const reported = state?.agent ?? null;
  const next = reported && nextChatAgent(catalog, reported, pick);
  const efforts = offeredEfforts(catalog, next);
  const change = reported && next ? chatAgentChange(reported, next) : {};

  useEffect(() => {
    if (!reported || !pick) return;
    const outstanding = outstandingPick(catalog, reported, pick);
    if (outstanding !== pick) setChatAgent(key, outstanding);
  }, [catalog, key, pick, reported, setChatAgent]);

  return {
    catalog,
    loading,
    /** What the chat's next message runs on; null when this phone cannot send to it. */
    next,
    /** The chat's own model is named by its host, which also knows one that has been turned off. */
    modelLabel:
      next && reported
        ? ((sameModel(next, reported) ? state?.agentLabel : null) ?? modelLabel(catalog, next))
        : null,
    /** Empty when the model offers no choice, which leaves nothing to show. */
    efforts,
    effortLabel: efforts.find((effort) => effort.id === next?.reasoningEffort)?.label ?? null,
    /** Why the chat cannot move to an Agent's other models; null when its host cannot move it. */
    switching: state?.agentSwitch ?? null,
    /** What a message sent now asks its host to change. */
    change,
    /** Whether a choice made here still waits for a message to carry it. */
    changed: Object.keys(change).length > 0,
    pickModel: (model: AgentModelChoice) => {
      if (reported) setChatAgent(key, pickChatModel(reported, pick, model));
    },
    pickEffort: (reasoningEffort: string) =>
      setChatAgent(key, { model: pick?.model ?? null, reasoningEffort }),
  };
};
