import { getIntl } from "@/lib/i18n";
import type { CodexAccountSnapshot, CodexConnectionState } from "@/lib/types";
import type { AppComponentState } from "../../../../../shared/app-components";
import {
  appComponentStatus,
  type AppComponentStatus,
} from "../../../app-components/app-component-status";

/** The Component install states in which Codex is on its way, or stopped on the way. */
export type RailCodexInstallStatus = Extract<
  AppComponentStatus,
  { readonly kind: "queued" | "downloading" | "installing" | "retrying" | "failed" }
>;

/** What the rail's account slot shows. */
export type RailAccountState =
  | { readonly kind: "signedIn" }
  | { readonly kind: "signedOut" }
  /** Codex itself hasn't arrived, so nothing can read the account yet. */
  | { readonly kind: "installing"; readonly status: RailCodexInstallStatus }
  /** Codex is turned off in Add-ons; the slot stays empty. */
  | { readonly kind: "off" }
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable"; readonly reason: string };

function installStatus(component: AppComponentState | undefined): RailCodexInstallStatus | null {
  if (!component) return null;
  const status = appComponentStatus(component);
  switch (status.kind) {
    case "queued":
    case "downloading":
    case "installing":
    case "retrying":
    case "failed":
      return status;
    default:
      return null;
  }
}

/**
 * The account slot follows what Nodex knows about the Codex account. While the Codex this account
 * runs on is still installing, the slot shows the install rather than guessing at the account; a
 * known account shows its usage, a known signed-out state offers sign-in, and anything still
 * unknown says whether it is loading or why it cannot load yet.
 */
export function resolveRailAccountState(
  account: CodexAccountSnapshot | null,
  connection: CodexConnectionState | undefined,
  component?: AppComponentState,
): RailAccountState {
  switch (account?.componentUnavailableReason) {
    case "turned-off":
      return { kind: "off" };
    case "installing":
    case "invalid": {
      // Main may still say installing for a moment after the files land; the account read follows.
      const status = installStatus(component);
      if (status) return { kind: "installing", status };
      break;
    }
    case "not-installed":
      // Nothing has needed Codex yet, and signing in is what installs it.
      if (!account.account) return { kind: "signedOut" };
      break;
  }
  if (account?.account) return { kind: "signedIn" };
  if (connection?.error?.code === "login-required" || account?.status === "ready")
    return { kind: "signedOut" };
  if (connection?.status === "missingBinary")
    return {
      kind: "unavailable",
      reason: getIntl().formatMessage({
        id: "conversation.railAccountState.notInstalled",
        defaultMessage: "Codex is not installed",
      }),
    };
  if (connection?.status === "error")
    return {
      kind: "unavailable",
      reason:
        connection.message ??
        getIntl().formatMessage({
          id: "conversation.railAccountState.cannotStart",
          defaultMessage: "Codex could not start",
        }),
    };
  if (connection?.status === "disconnected" && connection.lastConnectedAt !== undefined)
    return {
      kind: "unavailable",
      reason: getIntl().formatMessage({
        id: "conversation.railAccountState.disconnected",
        defaultMessage: "Codex disconnected",
      }),
    };
  if (account?.status === "unavailable")
    return {
      kind: "unavailable",
      reason: getIntl().formatMessage({
        id: "conversation.railAccountState.accountUnavailable",
        defaultMessage: "Can't reach your Codex account",
      }),
    };
  return { kind: "loading" };
}
