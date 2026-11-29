import { useIntl } from "@/lib/i18n";
import { isRemoteSpace } from "./lib/renderer-space";
import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { NodexHoverCardProvider } from "./components/ui/hover-card";
import { NodexTooltipProvider } from "./components/ui/tooltip";
import { BrowserSidebarThemeSynchronizer } from "./features/browser-sidebar/browser-sidebar-theme-synchronizer";
import { BrowserSidebarRuntimeSynchronizer } from "./features/browser-sidebar/browser-sidebar-runtime-synchronizer";
import { FileLinkOpenerProvider } from "./lib/use-file-link-opener";
import { TypographyProvider } from "./lib/use-typography-preferences";
import { ReducedMotionProvider } from "./lib/use-reduced-motion";
import { CodexServiceTierSettingsProvider } from "./lib/use-codex-service-tier-settings";
import { CodexThreadSettingsProvider } from "./lib/use-codex-thread-settings";
import { NodexQueryProvider } from "./lib/query-client";
import { useModThemes, usePluginAppCatalogChanges } from "./lib/plugin-app-adapter";
import { ThemeProvider } from "./lib/use-theme";
import { readAppUpdateStatus, subscribeAppUpdateStatus } from "./lib/app-update-runtime";
import type { AppUpdateStatus } from "./lib/types";
import { createMaitaiStore, MaitaiProvider, preloadEagerPersistedAtoms } from "./lib/maitai";
import { KeyboardLayoutProvider } from "./lib/keyboard-layout";
import { InAppDictationRouter } from "./features/dictation/in-app-dictation-router";
import { DevelopmentFeaturesProvider } from "./lib/development-features-context";
import {
  FAIL_CLOSED_RUNTIME_CAPABILITIES,
  type AppRuntimeCapabilities,
} from "../shared/runtime-capabilities";
import "katex/dist/katex.min.css";
import "./globals.css";

interface AppProvidersProps {
  children: ReactNode;
  runtimeCapabilities?: AppRuntimeCapabilities;
  /** Mini's panel leaves out what only a Workbench window runs. */
  surface?: "workbench" | "mini";
}

const AppUpdateStatusContext = createContext<AppUpdateStatus | null>(null);
const INITIAL_APP_UPDATE_STATUS: Omit<AppUpdateStatus, "message"> = {
  availableVersion: null,
  checkedAt: null,
  currentVersion: "dev",
  progressPercent: null,
  releaseDate: null,
  releaseName: null,
  releaseNotes: null,
  status: "unsupported",
  supported: false,
  totalBytes: null,
  transferredBytes: null,
  channel: "stable",
  channelChangeAllowed: false,
};

function isAppUpdateStatus(value: unknown): value is AppUpdateStatus {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AppUpdateStatus).status === "string" &&
    typeof (value as AppUpdateStatus).supported === "boolean" &&
    typeof (value as AppUpdateStatus).currentVersion === "string"
  );
}

export function AppUpdateStatusProvider({ children }: AppProvidersProps) {
  const intl = useIntl();
  const [status, setStatus] = useState<AppUpdateStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    let observedPush = false;
    const unsubscribe = subscribeAppUpdateStatus((nextStatus) => {
      if (cancelled) return;
      observedPush = true;
      setStatus(nextStatus);
    });
    void readAppUpdateStatus()
      .then((snapshot) => {
        if (!cancelled && !observedPush && isAppUpdateStatus(snapshot)) setStatus(snapshot);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const value = useMemo(
    () =>
      status ?? {
        ...INITIAL_APP_UPDATE_STATUS,
        message: intl.formatMessage({
          id: "components.appProviders.loadingUpdateStatus",
          defaultMessage: "App update status is loading.",
        }),
      },
    [intl, status],
  );
  return (
    <AppUpdateStatusContext.Provider value={value}>{children}</AppUpdateStatusContext.Provider>
  );
}

export function useAppUpdateStatus(): AppUpdateStatus | null {
  return useContext(AppUpdateStatusContext);
}

function ApplicationAppearance({ children }: { children: ReactNode }) {
  usePluginAppCatalogChanges();
  const modThemes = useModThemes();
  return <ThemeProvider modThemes={modThemes}>{children}</ThemeProvider>;
}

export function AppProviders({
  children,
  runtimeCapabilities = FAIL_CLOSED_RUNTIME_CAPABILITIES,
  surface = "workbench",
}: AppProvidersProps) {
  const ThreadSettingsProvider = surface === "workbench" ? CodexThreadSettingsProvider : Fragment;
  return (
    <DevelopmentFeaturesProvider capabilities={runtimeCapabilities}>
      <NodexQueryProvider>
        <RendererStateProvider>
          <ApplicationAppearance>
            <ReducedMotionProvider>
              <AppUpdateStatusProvider>
                <KeyboardLayoutProvider>
                  <InAppDictationRouter>
                    {surface === "workbench" && !isRemoteSpace() ? (
                      <>
                        <BrowserSidebarRuntimeSynchronizer />
                        <BrowserSidebarThemeSynchronizer />
                      </>
                    ) : null}
                    <TypographyProvider>
                      <FileLinkOpenerProvider>
                        <CodexServiceTierSettingsProvider>
                          <ThreadSettingsProvider>
                            <NodexHoverCardProvider>
                              <NodexTooltipProvider>{children}</NodexTooltipProvider>
                            </NodexHoverCardProvider>
                          </ThreadSettingsProvider>
                        </CodexServiceTierSettingsProvider>
                      </FileLinkOpenerProvider>
                    </TypographyProvider>
                  </InAppDictationRouter>
                </KeyboardLayoutProvider>
              </AppUpdateStatusProvider>
            </ReducedMotionProvider>
          </ApplicationAppearance>
        </RendererStateProvider>
      </NodexQueryProvider>
    </DevelopmentFeaturesProvider>
  );
}

export function RendererStateProvider({ children }: AppProvidersProps) {
  const queryClient = useQueryClient();
  const [store] = useState(() => {
    const nextStore = createMaitaiStore({ queryClient });
    void preloadEagerPersistedAtoms(nextStore);
    return nextStore;
  });
  return <MaitaiProvider store={store}>{children}</MaitaiProvider>;
}
