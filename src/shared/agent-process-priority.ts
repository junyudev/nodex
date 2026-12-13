/**
 * Agents, and every process they start, run below Nodex's own processes, so Nodex stays
 * responsive while Agents load the computer. On an idle computer an Agent's build runs as fast
 * as before; under contention it yields CPU and disk to Nodex. Nodex's own processes (Main,
 * windows, Core, Agent execution, Desktop Tools) and the person's own terminals keep their
 * normal priority.
 *
 * The policy is applied at launch, before the Agent runs any code, and every step `exec`s, so
 * the spawned PID, stdio and signals still belong to the Agent itself and nothing it starts
 * escapes the policy:
 *
 * - macOS clamps the Agent's QoS to utility (`taskpolicy -c utility`). The clamp caps CPU
 *   scheduling and the I/O tier and is inherited by every descendant. It is not the background
 *   clamp, which also throttles disk access hard.
 * - Linux raises the Agent's nice value by 10 through `nice`. Descendants inherit it, and so does
 *   their default disk priority wherever the I/O scheduler honors priorities. Without `nice`, it
 *   launches unchanged.
 * - Windows launches Agents unchanged.
 */
export interface AgentProcessLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

/** How this computer launches Agents, resolved once per process from its platform. */
export type AgentProcessPolicy =
  | { readonly kind: "utility-qos" }
  | { readonly kind: "nice"; readonly launcher: string }
  | { readonly kind: "unchanged" };

export const AGENT_NICE_INCREMENT = 10;

/**
 * Where Linux keeps `nice`. Nodex runs it by absolute path rather than through a shell, so the
 * Agent receives exactly the environment it was given: a shell would add its own variables.
 */
export const LINUX_NICE_LAUNCHERS = ["/usr/bin/nice", "/bin/nice"] as const;

/** The policy for `platform`; `linuxNice` is the first of `LINUX_NICE_LAUNCHERS` that exists. */
export const agentProcessPolicy = (
  platform: string,
  linuxNice: string | undefined,
): AgentProcessPolicy =>
  platform === "darwin"
    ? { kind: "utility-qos" }
    : platform === "linux" && linuxNice !== undefined
      ? { kind: "nice", launcher: linuxNice }
      : { kind: "unchanged" };

/**
 * Returns the launch that runs `command` under `policy`. `command` should be an existing
 * executable: a missing one would fail inside the launcher rather than at spawn.
 */
export function agentProcessLaunch(
  policy: AgentProcessPolicy,
  command: string,
  args: ReadonlyArray<string>,
): AgentProcessLaunch {
  switch (policy.kind) {
    case "utility-qos":
      return { command: "/usr/sbin/taskpolicy", args: ["-c", "utility", "--", command, ...args] };
    case "nice":
      return {
        command: policy.launcher,
        args: ["-n", String(AGENT_NICE_INCREMENT), command, ...args],
      };
    case "unchanged":
      return { command, args };
  }
}
