import { Hono } from "hono";
import type { AuthStore } from "./auth";
import { createCorsMiddleware } from "./cors";

export interface AppDeps {
  auth: AuthStore;
  getRemoteMode: () => boolean;
  setRemoteMode?: (enabled: boolean) => Promise<void> | void;
  isOpenCodeConnected?: () => boolean;
  port?: number;
  remoteURL?: string | null;
  pwaURL?: string | null;
  allowedOrigins?: string[];
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  app.use("*", createCorsMiddleware(deps.allowedOrigins ?? []));

  let localRemoteMode: boolean | null = null;
  const getRemoteMode = (): boolean => localRemoteMode ?? deps.getRemoteMode();
  const setRemoteMode = async (enabled: boolean): Promise<void> => {
    if (deps.setRemoteMode) await deps.setRemoteMode(enabled);
    localRemoteMode = enabled;
  };

  const bearerToken = (header: string | undefined): string | undefined => {
    if (!header) return undefined;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return match?.[1]?.trim();
  };

  const requireAdmin = (authorization: string | undefined): Response | null => {
    if (!deps.auth.hasValidAdminToken(bearerToken(authorization))) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    return null;
  };

  const readJson = async (request: Request): Promise<Record<string, unknown> | null> => {
    try {
      const body = await request.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) return null;
      return body as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.post("/api/pair", async (c) => {
    if (!getRemoteMode()) {
      return c.json({ error: "remote mode disabled" }, 403);
    }
    const body = await readJson(c.req.raw);
    if (!body || typeof body.code !== "string") {
      return c.json({ error: "invalid request" }, 400);
    }
    const token = deps.auth.exchangePairingCode(body.code);
    if (!token) {
      return c.json({ error: "invalid or expired code" }, 401);
    }
    return c.json({ token });
  });

  app.get("/api/admin/status", (c) => {
    const denied = requireAdmin(c.req.header("authorization"));
    if (denied) return denied;
    return c.json({
      remoteMode: getRemoteMode(),
      opencodeConnected: deps.isOpenCodeConnected?.() ?? false,
      port: deps.port ?? 0,
      remoteURL: deps.remoteURL ?? null,
      pwaURL: deps.pwaURL ?? null,
    });
  });

  app.post("/api/admin/remote-mode", async (c) => {
    const denied = requireAdmin(c.req.header("authorization"));
    if (denied) return denied;
    const body = await readJson(c.req.raw);
    if (!body || typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled boolean required" }, 400);
    }
    try {
      await setRemoteMode(body.enabled);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "remote mode failed" }, 500);
    }
    return c.json({ remoteMode: getRemoteMode() });
  });

  app.post("/api/admin/revoke-devices", (c) => {
    const denied = requireAdmin(c.req.header("authorization"));
    if (denied) return denied;
    deps.auth.revokeDevices();
    return c.body(null, 204);
  });

  app.post("/api/admin/pairing-code", (c) => {
    const denied = requireAdmin(c.req.header("authorization"));
    if (denied) return denied;
    if (!getRemoteMode()) {
      return c.json({ error: "remote mode disabled" }, 403);
    }
    const pwaURL = deps.pwaURL ?? null;
    const remoteURL = deps.remoteURL ?? null;
    if (pwaURL && !remoteURL) {
      return c.json({ error: "remote URL not configured" }, 400);
    }
    if (!pwaURL && !remoteURL) {
      return c.json({ error: "remote URL not configured" }, 400);
    }
    const { code, expiresAt } = deps.auth.createPairingCode(true);
    const url = pwaURL
      ? `${pwaURL}/#pair=${code}&api=${encodeURIComponent(remoteURL as string)}`
      : `${remoteURL}/#pair=${code}`;
    return c.json({ code, expiresAt, url });
  });

  return app;
}
