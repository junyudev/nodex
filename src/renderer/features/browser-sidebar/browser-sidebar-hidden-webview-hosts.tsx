import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  BrowserSidebarBrowserUseCaptureSurfaceEvent,
  BrowserSidebarDestroyWebviewRequest,
  BrowserSidebarThemeVariant,
  BrowserSidebarWebviewHostKind,
} from "../../../shared/browser-sidebar";
import {
  DEFAULT_BROWSER_DEVICE_TOOLBAR,
  effectiveBrowserDeviceToolbar,
  resolveBrowserPageViewport,
  type BrowserDeviceToolbar,
  type BrowserPageSize,
} from "../../../shared/browser/browser-page-viewport";
import {
  makeBrowserSidebarConversationScopeKey,
  matchesBrowserSidebarTabIdentity,
  requireWorkbenchBrowserTabProjectionId,
} from "../../../shared/browser-sidebar";
import { isBlankBrowserUrl } from "../../../shared/browser-url";
import { browserUseStorageId } from "@/lib/browser-use-presentation-model";
import type { WorkbenchTabProjection } from "@/lib/types";
import { notifyBrowserWebviewDestroyed } from "./browser-sidebar-commands";
import { useTheme } from "@/lib/use-theme";
import {
  browserSidebarRendererWebviewManager,
  type BrowserSidebarHostClaimInput,
  type BrowserSidebarHostLease,
} from "./browser-sidebar-webview-manager";
import { useBrowserSidebarRendererState } from "./browser-sidebar-renderer-state-store";
import {
  readBrowserConfigDeviceToolbar,
  readBrowserConfigFavicon,
  readBrowserConfigStorageId,
  readBrowserConfigTitle,
  readBrowserConfigUrl,
} from "./browser-sidebar-tab-config";

interface BrowserSidebarHiddenWebviewHostsProps {
  durableBrowserConversationId: string;
  browserViewScopeId: string;
  tabs: WorkbenchTabProjection[];
  mountedTabIds: ReadonlySet<string>;
  visibleTabIds: ReadonlySet<string>;
}

interface HiddenHostDescriptor {
  browserConversationId: string;
  browserViewScopeId: string;
  browserTabId: string;
  browserStorageId: string;
  projectId: string | null;
  hostKind: BrowserSidebarWebviewHostKind;
  initialUrl: string;
  title?: string;
  faviconUrl?: string;
  deviceToolbar?: BrowserDeviceToolbar;
  pageSize: BrowserPageSize | null;
  shouldPaint: boolean;
}

export function BrowserSidebarHiddenWebviewHosts({
  durableBrowserConversationId,
  browserViewScopeId,
  tabs,
  mountedTabIds,
  visibleTabIds,
}: BrowserSidebarHiddenWebviewHostsProps) {
  const { resolved: themeVariant } = useTheme();
  const {
    state: { tabs: snapshots },
    browserUseState,
  } = useBrowserSidebarRendererState();

  const descriptors = useMemo(() => {
    const liveBrowserUseTabs = browserUseState.tabs.filter(
      (tab) => tab.browserViewScopeId === browserViewScopeId && !tab.released,
    );
    const browserDescriptors = tabs.flatMap((tab): HiddenHostDescriptor[] => {
      if (tab.kind !== "browser") return [];
      if (visibleTabIds.has(tab.id) || mountedTabIds.has(tab.id)) return [];
      const browserTabId = requireWorkbenchBrowserTabProjectionId(tab);
      const identity = {
        browserConversationId: durableBrowserConversationId,
        browserViewScopeId,
        browserTabId,
      };
      if (
        liveBrowserUseTabs.some((runtimeTab) =>
          matchesBrowserSidebarTabIdentity(runtimeTab, identity),
        )
      )
        return [];
      const snapshot = snapshots.find((candidate) =>
        matchesBrowserSidebarTabIdentity(candidate, identity),
      );
      const snapshotUrl = snapshot?.url && !isBlankBrowserUrl(snapshot.url) ? snapshot.url : null;
      const configUrl = readBrowserConfigUrl(tab);
      const initialUrl = snapshotUrl ?? configUrl;
      if (isBlankBrowserUrl(initialUrl)) return [];
      if (snapshot && !snapshot.hasBrowserPage) return [];
      const deviceToolbar =
        snapshot?.deviceToolbar ??
        readBrowserConfigDeviceToolbar(tab) ??
        DEFAULT_BROWSER_DEVICE_TOOLBAR;
      return [
        {
          browserConversationId: durableBrowserConversationId,
          browserViewScopeId,
          browserTabId,
          browserStorageId:
            snapshot?.browserStorageId ??
            readBrowserConfigStorageId(tab) ??
            `browser:legacy:${browserTabId}`,
          projectId: tab.projectId,
          hostKind: "background",
          initialUrl,
          title: snapshot?.title ?? readBrowserConfigTitle(tab) ?? tab.title,
          faviconUrl: snapshot?.faviconUrl ?? readBrowserConfigFavicon(tab),
          deviceToolbar,
          pageSize: resolveBrowserPageViewport(deviceToolbar),
          shouldPaint: false,
        },
      ];
    });

    return browserDescriptors;
  }, [
    browserUseState,
    browserViewScopeId,
    durableBrowserConversationId,
    mountedTabIds,
    snapshots,
    tabs,
    visibleTabIds,
  ]);

  return (
    <>
      {descriptors.map((descriptor) => (
        <HiddenBrowserWebviewHost
          key={`${descriptor.hostKind}:${descriptor.browserConversationId}:${descriptor.browserViewScopeId}:${descriptor.browserTabId}`}
          descriptor={descriptor}
          themeVariant={themeVariant}
        />
      ))}
    </>
  );
}

/**
 * App-global materializer for the pages Agents control. A Browser session owns its guest
 * independently of any workbench route; panels only borrow presentation ownership for an existing
 * identity.
 */
export function BrowserSidebarBrowserUseWebviewHosts() {
  const { resolved: themeVariant } = useTheme();
  const {
    state: { tabs: snapshots },
    browserUseState,
  } = useBrowserSidebarRendererState();

  useEffect(() => {
    const unsubscribeBrowserUseCaptureSurface = window.api?.on(
      "browser-sidebar-browser-use-capture-surface",
      (payload) => {
        browserSidebarRendererWebviewManager.setBrowserUseCaptureSurface(
          payload as BrowserSidebarBrowserUseCaptureSurfaceEvent,
        );
      },
    );
    const unsubscribeDestroyWebview = window.api?.on(
      "browser-sidebar-destroy-webview",
      (payload) => {
        const request = payload as BrowserSidebarDestroyWebviewRequest | undefined;
        if (!request) return;
        browserSidebarRendererWebviewManager.destroyWebviewAtHostRequest(request, (event) => {
          void notifyBrowserWebviewDestroyed(event);
        });
      },
    );
    return () => {
      unsubscribeBrowserUseCaptureSurface?.();
      unsubscribeDestroyWebview?.();
    };
  }, []);

  const descriptors = useMemo(
    () =>
      browserUseState.tabs.flatMap((tab): HiddenHostDescriptor[] => {
        if (tab.released) return [];
        const snapshot = snapshots.find((candidate) =>
          matchesBrowserSidebarTabIdentity(candidate, tab),
        );
        return [
          {
            browserConversationId: tab.browserConversationId,
            browserViewScopeId: tab.browserViewScopeId,
            browserTabId: tab.browserTabId,
            browserStorageId: snapshot?.browserStorageId ?? browserUseStorageId(tab.browserTabId),
            projectId: tab.projectId,
            hostKind: "retained",
            initialUrl: tab.url,
            title: tab.title,
            pageSize: resolveBrowserPageViewport(
              effectiveBrowserDeviceToolbar(
                snapshot?.deviceToolbar ?? DEFAULT_BROWSER_DEVICE_TOOLBAR,
                tab.viewportSize,
              ),
            ),
            shouldPaint:
              browserUseState.activeBrowserTabIdsByConversationScope[
                makeBrowserSidebarConversationScopeKey(tab)
              ] === tab.browserTabId,
          },
        ];
      }),
    [browserUseState.activeBrowserTabIdsByConversationScope, browserUseState.tabs, snapshots],
  );

  return (
    <>
      {descriptors.map((descriptor) => (
        <HiddenBrowserWebviewHost
          key={`${descriptor.browserConversationId}:${descriptor.browserViewScopeId}:${descriptor.browserTabId}`}
          descriptor={descriptor}
          themeVariant={themeVariant}
        />
      ))}
    </>
  );
}

function HiddenBrowserWebviewHost({
  descriptor,
  themeVariant,
}: {
  descriptor: HiddenHostDescriptor;
  themeVariant: BrowserSidebarThemeVariant;
}) {
  // A retained Browser page owns one webview for the lifetime of its route identity. URL, title,
  // viewport, and presentation changes are live projections of that page, not remount signals.
  const [initialUrl] = useState(descriptor.initialUrl);
  const leaseRef = useRef<BrowserSidebarHostLease | null>(null);
  const claimInput = useMemo<BrowserSidebarHostClaimInput>(
    () => ({
      browserConversationId: descriptor.browserConversationId,
      browserViewScopeId: descriptor.browserViewScopeId,
      browserTabId: descriptor.browserTabId,
      browserStorageId: descriptor.browserStorageId,
      projectId: descriptor.projectId,
      hostKind: descriptor.hostKind,
      // No panel is mounted to register a hidden or retained tab.
      registerTab: {
        initialUrl,
        title: descriptor.title,
        faviconUrl: descriptor.faviconUrl,
        deviceToolbar: descriptor.deviceToolbar,
      },
      presentation: {
        bounds: null,
        isVisible: false,
        // Bootstrap and paint are separate leases. Only the actively controlled Browser Use page
        // paints while hidden; capture can temporarily supply a paint surface for any retained tab.
        shouldPaint: descriptor.shouldPaint,
        size: descriptor.pageSize,
      },
      themeVariant,
    }),
    [descriptor, initialUrl, themeVariant],
  );
  const readClaimInput = useEffectEvent(() => claimInput);

  useLayoutEffect(() => {
    if (!window.api) return undefined;
    if (isBlankBrowserUrl(initialUrl) && descriptor.hostKind !== "retained") return undefined;
    const lease = browserSidebarRendererWebviewManager.claimHost({
      ...readClaimInput(),
      browserConversationId: descriptor.browserConversationId,
      browserStorageId: descriptor.browserStorageId,
      browserTabId: descriptor.browserTabId,
      browserViewScopeId: descriptor.browserViewScopeId,
      hostKind: descriptor.hostKind,
      projectId: descriptor.projectId,
    });
    leaseRef.current = lease;
    return () => {
      if (leaseRef.current === lease) leaseRef.current = null;
      lease.release();
    };
  }, [
    descriptor.browserConversationId,
    descriptor.browserStorageId,
    descriptor.browserTabId,
    descriptor.browserViewScopeId,
    descriptor.hostKind,
    descriptor.projectId,
    initialUrl,
  ]);

  useLayoutEffect(() => {
    leaseRef.current?.update(claimInput);
  }, [claimInput]);

  return null;
}
