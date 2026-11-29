import { createContext, useContext, type ReactNode } from "react";

const NativeToolOutputThreadContext = createContext<string | null>(null);

export function ConversationToolOutputProvider({
  children,
  threadId,
}: {
  children: ReactNode;
  threadId: string | null;
}) {
  return (
    <NativeToolOutputThreadContext.Provider value={threadId}>
      {children}
    </NativeToolOutputThreadContext.Provider>
  );
}

export const useNativeToolOutputThreadId = () => useContext(NativeToolOutputThreadContext);
