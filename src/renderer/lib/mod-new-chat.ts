import { createContext, useContext } from "react";
import type { ModNewChat } from "../../shared/mods/new-chat";

/** The Workbench's command that opens a new chat as a Mod prepared it, for the person to send. */
export type OpenModNewChat = (projectId: string | null, chat: ModNewChat) => Promise<void>;

export const ModNewChatContext = createContext<OpenModNewChat | null>(null);

export const useOpenModNewChat = (): OpenModNewChat | null => useContext(ModNewChatContext);
