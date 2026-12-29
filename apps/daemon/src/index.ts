import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "./app";
import { AuthStore } from "./auth";
import { loadConfig, type DaemonConfig } from "./config";
import { Coordinator } from "./coordinator";
import { EventHub } from "./event-hub";
import { createLiveAdapter, type OpenCodeAdapter } from "./opencode";
import { createPushService } from "./push";
import {
  createCommandRunner,
  TailscaleServeController,
  type RemoteModeController,
} from "./remote-mode";
import { RoomProjector } from "./room-projector";
import { RoomStore } from "./room-store";
import { SessionMonitor } from "./session-monitor";
import { UploadStore } from "./uploads";

export interface StartDaemonOptions {
  config: DaemonConfig;
  adapter?: OpenCodeAdapter;
  controller?: RemoteModeController;
}

export interface RunningDaemon {
  url: string;
  port: number;
  stop: () => Promise<void>;
}

export async function startDaemon(options: StartDaemonOptions): Promise<RunningDaemon> {
  const { config } = options;
  const uploads = new UploadStore(join(config.dataDir, "uploads"));
  const store = new RoomStore(join(config.dataDir, "hazel.sqlite"));
  const adapter = options.adapter ?? createLiveAdapter();
  const hub = new EventHub();
  const monitor = new SessionMonitor(adapter, hub);
  const projector = new RoomProjector(
    store,
    hub,
    adapter,
    (sessionId) =>
      monitor.getSessions().find((session) => session.id === sessionId)?.title ?? sessionId,
  );
  const coordinator = new Coordinator({
    adapter,
    monitor,
    projector,
    store,
    hub,
    uploads,
  });
  const push = createPushService({
    file: join(config.dataDir, "push.json"),
    subject: config.pwaURL ?? config.remoteURL ?? undefined,
  });
  const detachPush = push.attach(hub);

  let app: Hono | null = null;
  let server: ReturnType<typeof Bun.serve> | null = null;
  const handler = (request: Request): Response | Promise<Response> =>
    app ? app.fetch(request) : new Response("starting", { status: 503 });

  try {
    // Bind first so port 0 resolves to the actual port before building the app.
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: config.port,
      fetch: handler,
    });
    const actualPort = server.port ?? config.port;
    const remoteMode =
      options.controller ??
      new TailscaleServeController(createCommandRunner(), actualPort);
    try {
      await remoteMode.setEnabled(false);
    } catch {
      // reconcile remote mode OFF best-effort
    }
    app = createApp({
      auth: new AuthStore(config.configDir),
      coordinator,
      monitor,
      projector,
      hub,
      uploads,
      remoteMode,
      push,
      port: actualPort,
      remoteURL: config.remoteURL,
      pwaURL: config.pwaURL,
      allowedOrigins: config.allowedOrigins,
    });
    await coordinator.start();

    const runtimePath = join(config.configDir, "runtime.json");
    writeFileSync(
      runtimePath,
      JSON.stringify({
        pid: process.pid,
        port: actualPort,
        startedAt: Math.floor(Date.now() / 1000),
      }),
      { mode: 0o600 },
    );
    chmodSync(runtimePath, 0o600);

    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      detachPush();
      coordinator.stop();
      try {
        await remoteMode.setEnabled(false);
      } catch {
        // best-effort remote mode disable on shutdown
      }
      try {
        store.close();
      } catch {
        // already closed
      }
      try {
        server?.stop(true);
      } catch {
        // already stopped
      }
      if (existsSync(runtimePath)) rmSync(runtimePath, { force: true });
    };

    return {
      url: `http://127.0.0.1:${actualPort}`,
      port: actualPort,
      stop,
    };
  } catch (err) {
    try {
      coordinator.stop();
    } catch {}
    try {
      store.close();
    } catch {}
    try {
      server?.stop(true);
    } catch {}
    throw err;
  }
}

if (import.meta.main) {
  const config = loadConfig();
  startDaemon({ config })
    .then((daemon) => {
      console.log(`Hazel daemon listening on ${daemon.url}`);
      let shuttingDown = false;
      const shutdown = () => {
        if (shuttingDown) return;
        shuttingDown = true;
        void daemon
          .stop()
          .catch(() => {})
          .finally(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
