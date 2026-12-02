import {
  MCP_APP_HTML_MAX_BYTES,
  normalizeMcpCspDomain,
  type NormalizeMcpCspDomainOptions,
} from "../../shared/mcp-app/mcp-app-resource-contract";

type LocalDocument = { readonly html: string; readonly policy: string };

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function sources(values: unknown, kind: NormalizeMcpCspDomainOptions["kind"]): string[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value: unknown) => {
    if (typeof value !== "string") return [];
    const source = normalizeMcpCspDomain(value, { kind });
    return source && !/[,\s"';]/u.test(source) ? [source] : [];
  });
}

function directive(name: string, values: string[]): string {
  return `${name} ${values.length ? [...new Set(values)].join(" ") : "'none'"}`;
}

export function readLocalMcpAppDocument(value: unknown, shellOrigin: string): LocalDocument {
  const { html, csp: rawCsp } = asRecord(value);
  if (typeof html !== "string" || Buffer.byteLength(html) > MCP_APP_HTML_MAX_BYTES)
    throw new Error("Invalid MCP App document");
  const csp = asRecord(rawCsp);
  const resource = sources(csp.resourceDomains, "resource");
  const media = ["data:", "blob:", ...resource];
  return {
    html,
    policy: [
      "default-src 'none'",
      "form-action 'none'",
      "sandbox allow-scripts allow-same-origin",
      `frame-ancestors ${shellOrigin}`,
      directive("connect-src", [...sources(csp.connectDomains, "connect"), ...resource]),
      directive("script-src", ["'unsafe-inline'", ...resource]),
      directive("style-src", ["'unsafe-inline'", ...resource]),
      directive("img-src", media),
      directive("font-src", media),
      directive("media-src", media),
      directive("frame-src", sources(csp.frameDomains, "frame")),
      directive("base-uri", sources(csp.baseUriDomains, "base")),
    ].join("; "),
  };
}

/** Response policy applies before parsing even when the app supplies its own head or CSP. */
export function localMcpAppHtmlResponse(html: string, policy: string): Response {
  return new Response(html, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Security-Policy": policy,
      "Content-Type": "text/html; charset=utf-8",
      "X-DNS-Prefetch-Control": "off",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function localMcpAppShellResponse(contentOrigin: string): Response {
  return localMcpAppHtmlResponse(
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body,iframe{display:block;width:100%;height:100%;border:0;margin:0}</style></head><body></body></html>',
    `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; frame-src ${contentOrigin}`,
  );
}
