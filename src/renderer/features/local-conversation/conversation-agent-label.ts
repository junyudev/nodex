import { createContext } from "react";

/** The name of the Agent a conversation runs on, for a transcript that speaks of it. */
export const ConversationAgentLabelContext = createContext<string | null>(null);
