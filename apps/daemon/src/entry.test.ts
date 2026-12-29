import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config";
import { startDaemon } from "./index";
import type { OpenCodeAdapter } from "./opencode";
import type { RemoteModeController } from "./remote-mode";

function fakeAdapter(): OpenCodeAdapter {
  return {
    discover: async () => {},
    isConnected: () => true,
    listSessions: async () => [
      { id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null },
    ],
    prompt: async (input) => ({ id: "om1", sessionID: input.sessionID, time: { created: 1 } }),
    listPermissions: async () => [],
    replyPermission: async () => {},
    listMessages: async () => [],
    subscribe: async function* (signal) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
  };
}

function fakeController(initial: boolean): RemoteModeController & { calls: boolean[] } {
  let enabled = initial;
  const calls: boolean[] = [];
  return {
    get enabled() {
      return enabled;
    },
    calls,
    async setEnabled(value: boolean) {
      calls.push(value);
      enabled = value;
    },
  };
}

test("startDaemon binds a port, writes runtime.json, serves health, and cleans up on stop", async () => {
  const base = mkdtempSync(join(tmpdir(), "hazel-entry-"));
  const config = loadConfig({
    HAZEL_CONFIG_DIR: join(base, "config"),
    HAZEL_DATA_DIR: join(base, "data"),
    HAZEL_PORT: "0",
    HAZEL_REMOTE_URL: "https://mac.tail.ts.net",
  });
  const controller = fakeController(true);
  const daemon = await startDaemon({
    config,
    adapter: fakeAdapter(),
    controller,
  });

  try {
    expect(daemon.port).toBeGreaterThan(0);
    expect(daemon.url).toBe(`http://127.0.0.1:${daemon.port}`);
    expect(controller.enabled).toBe(false);
    expect(controller.calls[0]).toBe(false);

    const health = await fetch(`${daemon.url}/api/health`);
    expect(health.status).toBe(200);
    const body = (await health.json()) as { ok: boolean; opencodeConnected: boolean };
    expect(body.ok).toBe(true);
    expect(body.opencodeConnected).toBe(true);

    const runtimePath = join(config.configDir, "runtime.json");
    expect(existsSync(runtimePath)).toBe(true);
    expect(statSync(runtimePath).mode & 0o777).toBe(0o600);
    const runtime = JSON.parse(readFileSync(runtimePath, "utf8")) as {
      pid: number;
      port: number;
      startedAt: number;
    };
    expect(runtime.pid).toBe(process.pid);
    expect(runtime.port).toBe(daemon.port);
    expect(Number.isInteger(runtime.startedAt)).toBe(true);
    expect(existsSync(join(config.dataDir, "hazel.sqlite"))).toBe(true);
  } finally {
    await daemon.stop();
  }

  expect(existsSync(join(config.configDir, "runtime.json"))).toBe(false);
  expect(controller.enabled).toBe(false);

  await expect(fetch(`${daemon.url}/api/health`)).rejects.toThrow();
  await daemon.stop();
});
