import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The scripted peers that stand in for an Agent provider's executable. */
export type ScriptedAgentPeer =
  | "cross-provider-peer.mjs"
  | "scripted-claude-agent.mjs"
  | "scripted-opencode-agent.mjs";

export const scriptedRuntimeSource = (name: string): string =>
  path.resolve("scripts/scenarios/runtime", name);

/**
 * The body of an executable that runs a peer module where it lives. Running it in place lets the
 * peer import its sibling fixtures, such as the versions it reports. `environment` gives defaults;
 * a variable the process already has wins.
 */
export function scriptedAgentExecutable(
  module: string,
  environment: Readonly<Record<string, string>> = {},
): string {
  const source = path.resolve(module);
  if (!/\.m?js$/u.test(source))
    throw new Error(`A scripted Agent peer must be a JavaScript module, not ${source}`);
  return [
    `#!${process.execPath}`,
    ...Object.entries(environment).map(
      ([name, value]) => `process.env[${JSON.stringify(name)}] ??= ${JSON.stringify(value)};`,
    ),
    `import(${JSON.stringify(pathToFileURL(source).href)});`,
    "",
  ].join("\n");
}

/**
 * Installs a scripted peer as the executable a provider is configured with. Name the executable
 * after the provider it stands in for: a peer that plays several takes its part from that name.
 */
export function installScriptedAgentPeer(
  executable: string,
  peer: ScriptedAgentPeer,
  environment?: Readonly<Record<string, string>>,
): string {
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, scriptedAgentExecutable(scriptedRuntimeSource(peer), environment), {
    mode: 0o755,
  });
  return executable;
}
