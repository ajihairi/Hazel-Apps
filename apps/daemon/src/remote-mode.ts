import { spawn } from "node:child_process";

export interface CommandRunner {
  run(
    command: string,
    args: string[],
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface RemoteModeController {
  readonly enabled: boolean;
  setEnabled(enabled: boolean): Promise<void>;
}

export class RemoteModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RemoteModeError";
  }
}

export class TailscaleServeController implements RemoteModeController {
  private active = false;
  private reconciled = false;
  private readonly runner: CommandRunner;
  private readonly port: number;
  private readonly bin: string;

  constructor(runner: CommandRunner, port: number, bin = "tailscale") {
    this.runner = runner;
    this.port = port;
    this.bin = bin;
  }

  get enabled(): boolean {
    return this.active;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    // First disable reconciles stale Tailscale Serve state from a previous run.
    if (enabled === this.active && (enabled || this.reconciled)) return;
    const args = enabled
      ? ["serve", "--bg", `http://127.0.0.1:${this.port}`]
      : ["serve", "reset"];
    try {
      const result = await this.runner.run(this.bin, args);
      if (result.exitCode !== 0) {
        const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
        throw new RemoteModeError(`tailscale ${args.join(" ")} failed: ${detail}`);
      }
    } catch (err) {
      if (err instanceof RemoteModeError) throw err;
      throw new RemoteModeError(
        `tailscale ${args.join(" ")} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.active = enabled;
    this.reconciled = true;
  }
}

export function createCommandRunner(): CommandRunner {
  return {
    run(command, args) {
      return new Promise((resolve) => {
        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (exitCode: number) => {
          if (settled) return;
          settled = true;
          resolve({ exitCode, stdout, stderr });
        };
        try {
          const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
          child.stdout?.setEncoding("utf8");
          child.stderr?.setEncoding("utf8");
          child.stdout?.on("data", (chunk: string) => {
            stdout += chunk;
          });
          child.stderr?.on("data", (chunk: string) => {
            stderr += chunk;
          });
          child.on("error", (err) => {
            stderr += err.message;
            finish(127);
          });
          child.on("close", (code) => finish(code ?? 1));
        } catch (err) {
          stderr += err instanceof Error ? err.message : String(err);
          finish(127);
        }
      });
    },
  };
}
