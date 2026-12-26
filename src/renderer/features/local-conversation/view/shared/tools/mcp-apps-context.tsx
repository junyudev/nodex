import { createContext, useContext, type ReactNode } from "react";
import type { ProtocolAppInfo } from "../../../../../lib/types";

const NO_APPS: readonly ProtocolAppInfo[] = [];

const ThreadMcpAppsContext = createContext(NO_APPS);

export function ThreadMcpAppsProvider({
  apps = NO_APPS,
  children,
}: {
  apps?: readonly ProtocolAppInfo[];
  children: ReactNode;
}) {
  return <ThreadMcpAppsContext.Provider value={apps}>{children}</ThreadMcpAppsContext.Provider>;
}

export function useThreadMcpApps(): readonly ProtocolAppInfo[] {
  return useContext(ThreadMcpAppsContext);
}
