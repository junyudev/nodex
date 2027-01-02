import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  pluginAppBindingKey,
  type PluginAppBinding,
} from "../../../../shared/agent-plugins/app-binding";
import type { AgentPluginResult, PluginAppLaunch } from "../../../../shared/agent-plugins/ipc";
import type { ModNewChat } from "../../../../shared/mods/new-chat";
import { MOD_TOAST_TONES, MOD_VIEW_METHODS } from "../../../../shared/mods/nodex-tools";
import { modNameFromId } from "../../../../shared/mods/registry";
import {
  MOD_UI_METHODS,
  MOD_UI_NEEDS_ACTION,
  type ModUiProblem,
} from "../../../../shared/mods/ui/protocol";
import { parseNodexDestination } from "../../../../shared/nodex-reference";
import { ModUiStore } from "@/features/mods/ui/mod-ui-store";
import { useAgentHistoryAccessQuestion } from "@/features/usage-history/agent-history-access";
import { toast } from "@/components/ui/toast";
import { getIntl } from "@/lib/i18n";
import { openLink as openLinkOutside } from "@/lib/link-opening";
import type { McpAppFollowUpMessage } from "@/lib/mcp-app/mcp-app-follow-up";
import { McpAppRpcError } from "@/lib/mcp-app/mcp-app-host-dispatcher";
import { McpAppRuntime, type PluginAppRuntimeConfig } from "@/lib/mcp-app/mcp-app-runtime";
import { localizePluginApp } from "../../../../shared/mods/localize";
import { useOpenModNewChat } from "@/lib/mod-new-chat";
import { useGuestNodexReferenceOpener } from "@/lib/nodex-reference-router";
import { pluginAppAdapter } from "@/lib/plugin-app-adapter";
import { rendererSpaceId } from "@/lib/renderer-space";
import { useLinkOpening } from "@/lib/web-link-navigation";

export interface PluginAppConversation {
  readonly send: (message: McpAppFollowUpMessage, id: string) => Promise<void>;
  readonly update?: (id: string, value: unknown) => { readonly updateId?: string };
}

type SessionState =
  | { readonly status: "loading" | "ready" | "unavailable" }
  | { readonly status: "failed"; readonly problem?: ModUiProblem };

export interface PluginAppSession {
  /** The element that holds the view's sandbox. */
  readonly sandbox: RefObject<HTMLDivElement | null>;
  readonly state: SessionState;
  /** Set for a view that Nodex draws. Its sandbox shows nothing. */
  readonly native: ModUiStore | null;
  readonly openLink: (href: string) => void;
  readonly dialog: ReactNode;
}

/** A view that is lost again this soon after it opened has a problem that opening does not fix. */
const SETTLED_AFTER_MS = 10_000;
const MAX_EARLY_LOSSES = 3;

const inactive = () => new McpAppRpcError("The app is unavailable.", -32000);

function showToast(viewId: string, leading: ReactNode, params: unknown) {
  const { message, tone } = (params ?? {}) as {
    readonly message?: unknown;
    readonly tone?: unknown;
  };
  if (typeof message !== "string" || !message.trim())
    throw new McpAppRpcError("A toast needs a message.", -32602);
  const level = MOD_TOAST_TONES.find((known) => known === tone) ?? "info";
  // One id for each view: a new message takes the place of its last one.
  toast[level](message.trim().slice(0, 300), { id: `mod-view:${viewId}`, leading });
  return {};
}

/**
 * Keeps one Mod or plugin view running while it is on screen. A view whose package changed opens
 * again by itself, and one that cannot open yet waits for the next change to the installed Mods.
 */
export function usePluginAppSession({
  binding,
  conversation,
  unavailable = false,
  logo,
}: {
  readonly binding: PluginAppBinding;
  readonly conversation?: PluginAppConversation;
  readonly unavailable?: boolean;
  /** The Mod's mark beside what it says outside its own view. */
  readonly logo: ReactNode;
}): PluginAppSession {
  const sandbox = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const [native, setNative] = useState<ModUiStore | null>(null);
  const openNodexReference = useGuestNodexReferenceOpener(
    binding.kind === "thread" ? binding.sessionId : undefined,
  );
  const openWebLink = useLinkOpening()?.openLink ?? openLinkOutside;
  const accessQuestion = useAgentHistoryAccessQuestion();
  const openNewChat = useOpenModNewChat();
  const outside = useRef({ openWebLink, openNewChat, logo, ask: accessQuestion.ask });
  useEffect(() => {
    outside.current = { openWebLink, openNewChat, logo, ask: accessQuestion.ask };
  });

  useEffect(() => {
    const container = sandbox.current;
    if (!container || unavailable) return;
    let closed = false;
    let release = () => {};
    /** Opening failed, so a change to the installed Mods may help. */
    let waiting = false;
    let opening = false;
    let changes = 0;
    let earlyLosses = 0;
    const modId = modNameFromId(binding.pluginId) ? binding.pluginId : undefined;

    const closeView = (viewId: string) =>
      void pluginAppAdapter.close(viewId).catch(() => undefined);

    const run = (launch: PluginAppLaunch) => {
      const { viewId } = launch;
      const openedAt = performance.now();
      let retired = false;
      const report = (problem: ModUiProblem) => {
        if (problem.fatal) setState({ status: "failed", problem });
        void pluginAppAdapter
          .request(viewId, MOD_UI_METHODS.report, problem)
          .catch(() => undefined);
      };
      const store = launch.native
        ? new ModUiStore({
            send: (event) => runtime.notify(MOD_UI_METHODS.event, { ...event }),
            report,
          })
        : null;
      const onUi = (method: string, params: unknown) => {
        if (!store) return false;
        if (method === MOD_UI_METHODS.report) {
          report(params as ModUiProblem);
          return true;
        }
        if (method !== MOD_UI_METHODS.render) return false;
        // The tree of the package before this one stays until there is a new one to show.
        if (!store.receive(params)) return true;
        setNative(store);
        setState((current) => (current.status === "ready" ? current : { status: "ready" }));
        return true;
      };
      /** A native view acts on a person's behalf only right after they did something in it. */
      const requireAction = () => {
        if (store && !store.followsAction()) throw new McpAppRpcError(MOD_UI_NEEDS_ACTION, -32000);
      };
      const config: PluginAppRuntimeConfig = {
        capabilityId: viewId,
        resource: launch.resource,
        toolInput: launch.toolInput,
        toolResult: launch.toolResult,
        openLink: async (request) => {
          requireAction();
          return outside.current.openWebLink(request);
        },
        openNodexReference:
          openNodexReference &&
          (async (destination, isCurrent) => {
            requireAction();
            return openNodexReference(destination, isCurrent);
          }),
        sendFollowUpMessage: conversation
          ? async (message) => {
              requireAction();
              await pluginAppAdapter.request(viewId, "ui/message", undefined);
              if (retired) throw inactive();
              return conversation.send(message, viewId);
            }
          : undefined,
        modelContext: conversation?.update
          ? {
              identity: viewId,
              isCurrent: () => !retired,
              update: async (value) => {
                await pluginAppAdapter.request(viewId, "ui/update-model-context", undefined);
                if (retired) throw inactive();
                return conversation.update!(viewId, value);
              },
            }
          : undefined,
        pluginApp: {
          modId,
          fullscreen: binding.kind === "global",
          originKey: JSON.stringify([
            "plugin",
            rendererSpaceId(),
            binding.projectId,
            binding.pluginId,
            pluginAppBindingKey(binding),
          ]),
          fileResource: binding.kind === "file",
          request: async (method, params) => {
            if (onUi(method, params)) return {};
            if (modId && method === MOD_VIEW_METHODS.showToast)
              return showToast(viewId, outside.current.logo, params);
            if (method === MOD_VIEW_METHODS.startChat) requireAction();
            // Nodex cannot see what a person does inside a view that draws itself.
            const afterAction = store?.followsAction() ?? false;
            const result = await pluginAppAdapter.request(viewId, method, params, afterAction);
            if (method === MOD_VIEW_METHODS.startChat) {
              const { openNewChat } = outside.current;
              if (retired || !openNewChat) throw inactive();
              await openNewChat(binding.projectId, result as ModNewChat);
              return {};
            }
            if (method !== MOD_VIEW_METHODS.setAccess) return result;
            // Main said this Mod may ask; Nodex asks the person and makes the change itself.
            const { granted } = params as { readonly granted: boolean };
            const name = localizePluginApp(binding.presentation, getIntl().locale).pluginName;
            const access = await outside.current.ask(granted, name ?? null);
            if (retired) throw inactive();
            return { access };
          },
        },
      };
      const runtime = new McpAppRuntime(config);
      container.append(runtime.element);
      const unsubscribeRuntime = runtime.subscribe(() => {
        const { status } = runtime.getSnapshot();
        if (status === "ready" && !store) setState({ status: "ready" });
        if (status !== "error") return;
        release();
        setState({ status: "failed" });
      });
      const unsubscribeView = pluginAppAdapter.subscribe((event) => {
        if (event.kind === "catalog-changed" || event.viewId !== viewId) return;
        if (event.kind === "resource-updated") {
          runtime.notify("notifications/resources/updated", { uri: event.uri });
          return;
        }
        if (event.kind === "input-updated") {
          runtime.update({ ...config, toolInput: event.toolInput });
          return;
        }
        if (event.kind === "stored-changed") {
          runtime.notify(MOD_UI_METHODS.storedChanged, { ...event.change });
          return;
        }
        release();
        earlyLosses = performance.now() - openedAt < SETTLED_AFTER_MS ? earlyLosses + 1 : 0;
        if (earlyLosses >= MAX_EARLY_LOSSES) {
          earlyLosses = 0;
          waiting = true;
          setState({ status: "unavailable" });
          return;
        }
        if (!store) setState({ status: "loading" });
        void start();
      });
      release = () => {
        retired = true;
        release = () => {};
        unsubscribeRuntime();
        unsubscribeView();
        closeView(viewId);
        void runtime.dispose();
      };
    };

    const start = async () => {
      opening = true;
      waiting = false;
      const seen = changes;
      const result: AgentPluginResult<PluginAppLaunch> = await pluginAppAdapter
        .open(binding)
        .catch(() => ({ ok: false, error: { code: "service_unavailable", message: "" } }));
      opening = false;
      if (closed) {
        if (result.ok) closeView(result.value.viewId);
        return;
      }
      if (result.ok) return run(result.value);
      // The package changed while it opened.
      if (changes !== seen) return start();
      waiting = true;
      const { code, message, path } = result.error;
      setState(
        code === "app_unavailable"
          ? { status: "unavailable" }
          : { status: "failed", ...(code === "view_problem" && { problem: { message, path } }) },
      );
    };

    const unsubscribeChanges = pluginAppAdapter.subscribe((event) => {
      if (event.kind !== "catalog-changed") return;
      changes += 1;
      if (waiting && !opening) void start();
    });
    void start();
    return () => {
      closed = true;
      unsubscribeChanges();
      release();
    };
  }, [binding, conversation, unavailable, openNodexReference]);

  const openLink = useCallback(
    (href: string) => {
      const destination = parseNodexDestination(href);
      if (destination && openNodexReference) {
        void openNodexReference(destination, () => sandbox.current !== null);
        return;
      }
      void outside.current.openWebLink({
        url: href,
        initiator: "mcp_app_resource",
        source: "manual",
      });
    },
    [openNodexReference],
  );
  return {
    sandbox,
    state: unavailable ? { status: "unavailable" } : state,
    native,
    openLink,
    dialog: accessQuestion.dialog,
  };
}
