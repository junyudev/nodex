const JOB_MODE = "--desktop-tools-job";

export interface WindowsJobLaunch {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/** The same native job command supports MCP stdio and a supervised helper stream. */
export function windowsJobCommand(
  command: string,
  launch: WindowsJobLaunch,
  stdio: "inherit" | "relay",
): { command: string; args: string[] } {
  return {
    command,
    args: [
      JOB_MODE,
      stdio,
      launch.executable,
      launch.cwd,
      JSON.stringify(launch.env),
      ...launch.args,
    ],
  };
}

/** The JSON environment a job command gives its program; undefined for any other command. */
export const windowsJobEnvironment = (args: readonly string[]): string | undefined =>
  args[0] === JOB_MODE ? args[4] : undefined;
