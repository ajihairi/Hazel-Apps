import type { MiddlewareHandler } from "hono";

const DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];

export function resolveAllowedOrigins(configured: string[] = []): Set<string> {
  return new Set([...configured, ...DEV_ORIGINS]);
}

export function createCorsMiddleware(allowedOrigins: string[] = []): MiddlewareHandler {
  const allowed = resolveAllowedOrigins(allowedOrigins);
  return async (c, next) => {
    const origin = c.req.header("origin");
    const isAllowed = typeof origin === "string" && allowed.has(origin);
    if (isAllowed) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Vary", "Origin");
      c.header("Access-Control-Allow-Headers", "Authorization, Content-Type");
      c.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    }
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204);
    }
    await next();
  };
}
