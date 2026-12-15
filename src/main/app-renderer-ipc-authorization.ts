import {
  APP_RENDERER_HOST,
  APP_RENDERER_ORIGIN,
  APP_RENDERER_PROTOCOL_SCHEME,
} from "../shared/app-renderer-policy";

export interface AppRendererIpcSenderFacts {
  readonly developmentOrigin?: string | null;
  readonly hasOwnerWindow: boolean;
  readonly senderType: string;
  readonly senderUrl: string;
  readonly isMainFrame: boolean;
}

/**
 * The exact origin the app renderer's document runs at, as the browser reports it to servers,
 * or null when the URL is not the app renderer's.
 */
export function trustedAppRendererOrigin(
  senderUrl: string,
  developmentOrigin: string | null | undefined,
): string | null {
  try {
    const sender = new URL(senderUrl);
    if (
      sender.protocol === `${APP_RENDERER_PROTOCOL_SCHEME}:` &&
      sender.hostname === APP_RENDERER_HOST &&
      !sender.port &&
      !sender.username &&
      !sender.password
    ) {
      // URL reports an opaque origin for the custom scheme; the renderer's is the standard one.
      return APP_RENDERER_ORIGIN;
    }
    if (!developmentOrigin) return null;
    const expected = new URL(developmentOrigin);
    return (sender.protocol === "http:" || sender.protocol === "https:") &&
      sender.origin === expected.origin
      ? sender.origin
      : null;
  } catch {
    return null;
  }
}

export function hasTrustedAppRendererOrigin(
  senderUrl: string,
  developmentOrigin: string | null | undefined,
): boolean {
  return trustedAppRendererOrigin(senderUrl, developmentOrigin) !== null;
}

export function isTrustedAppRendererIpcSender(facts: AppRendererIpcSenderFacts): boolean {
  return (
    facts.hasOwnerWindow &&
    facts.senderType === "window" &&
    facts.isMainFrame &&
    hasTrustedAppRendererOrigin(facts.senderUrl, facts.developmentOrigin)
  );
}
