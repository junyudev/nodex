import { isIP } from "node:net";
import * as Effect from "effect/Effect";
import { execFileAsync } from "./child-stdio-errors";

type Environment = Readonly<Record<string, string | undefined>>;

function fixedProxy(settings: Map<string, string>, scheme: "HTTP" | "HTTPS") {
  if (settings.get(scheme + "Enable") !== "1") return;
  const host = settings.get(scheme + "Proxy");
  const port = settings.get(scheme + "Port");
  if (!host || !port || !/^\d+$/u.test(port) || Number(port) < 1 || Number(port) > 65535) return;
  const address = host.replace(/^\[(.*)\]$/u, "$1");
  if (isIP(address) === 6) return "http://[" + address + "]:" + port;
  if (!/^[a-z0-9._-]+$/iu.test(host)) return;
  // macOS Secure Web Proxy uses HTTP CONNECT for HTTPS destinations.
  return "http://" + host + ":" + port;
}

export function macModelProxyDefaults(
  output: string,
  environment: Environment,
): Record<string, string> {
  // Even an empty proxy override is an explicit routing choice.
  if (
    Object.keys(environment).some(
      (name) => /^(?:https?|all)_proxy$/iu.test(name) && environment[name] !== undefined,
    )
  )
    return {};
  const settings = new Map<string, string>();
  for (const [, name, value] of output.matchAll(/^  (\w+) : (.+)$/gmu)) {
    if (name && value) settings.set(name, value);
  }
  // A process-wide variable cannot represent a PAC decision for one destination.
  if (
    settings.get("ProxyAutoConfigEnable") === "1" ||
    settings.get("ProxyAutoDiscoveryEnable") === "1"
  )
    return {};
  const http = fixedProxy(settings, "HTTP");
  const https = fixedProxy(settings, "HTTPS");
  if (!http && !https) return {};
  const list = /^  ExceptionsList : <array> \{\n([\s\S]*?)^  \}/mu.exec(output)?.[1] ?? "";
  const exceptions = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  for (const [, host] of list.matchAll(/^    \d+ : (\S+)$/gmu)) if (host) exceptions.add(host);
  for (const value of [environment.no_proxy, environment.NO_PROXY]) {
    for (const host of value?.split(",") ?? []) if (host.trim()) exceptions.add(host.trim());
  }
  const bypass = [...exceptions].join(",");
  return {
    ...(http ? { HTTP_PROXY: http } : {}),
    ...(https ? { HTTPS_PROXY: https } : {}),
    NO_PROXY: bypass,
    ...(environment.no_proxy !== undefined ? { no_proxy: bypass } : {}),
  };
}

// Read on provider configuration so a refresh can retire a route after a network change.
export const managedModelProxy = Effect.fn("managedModelProxy")(function* (
  platform: string,
  environment: Environment,
) {
  if (platform !== "darwin") return {};
  return yield* Effect.tryPromise((signal) =>
    execFileAsync("/usr/sbin/scutil", ["--proxy"], {
      env: {},
      encoding: "utf8",
      signal,
      maxBuffer: 65536,
      timeout: 2000,
    }),
  ).pipe(
    Effect.map(({ stdout }) => macModelProxyDefaults(stdout, environment)),
    Effect.orElseSucceed(() => ({})),
  );
});
