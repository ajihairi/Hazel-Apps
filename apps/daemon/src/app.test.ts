import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppDeps } from "./app";
import { AuthStore } from "./auth";
import { UploadStore } from "./uploads";

function makeDeps(
  auth: AuthStore,
  overrides: Partial<AppDeps> & { remoteMode?: AppDeps["remoteMode"] } = {},
): AppDeps {
  return {
    auth,
    coordinator: {
      isConnected: () => true,
      sendMessage: async () => {
        throw new Error("not used");
      },
      replyPermission: async () => {},
    },
    monitor: { getSessions: () => [], getPermissions: () => [] },
    projector: { listMessages: () => [] },
    hub: { subscribe: () => () => {} },
    uploads: new UploadStore(mkdtempSync(join(tmpdir(), "hazel-app-uploads-"))),
    remoteMode: {
      enabled: false,
      setEnabled: async () => {},
    },
    port: 4788,
    remoteURL: null,
    pwaURL: null,
    ...overrides,
  };
}

test("pair rejects when remote mode off and admin status needs admin token", async () => {
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-app-")));
  let remote = false;
  const deps = makeDeps(auth);
  Object.defineProperty(deps.remoteMode, "enabled", { get: () => remote });
  const app = createApp(deps);
  expect((await app.request("/api/health")).status).toBe(200);
  expect((await app.request("/api/admin/status")).status).toBe(401);
  expect(
    (await app.request("/api/admin/status", { headers: { Authorization: `Bearer ${auth.adminToken}` } })).status,
  ).toBe(200);
  expect(
    (
      await app.request("/api/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "000000" }),
      })
    ).status,
  ).toBe(403);
  remote = true;
  const code = auth.createPairingCode(true);
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: code.code }),
  });
  expect(paired.status).toBe(200);
  expect(((await paired.json()) as { token: string }).token).toMatch(/^[0-9a-f]{64}$/);
});

test("pair returns 401 for invalid code and 400 for malformed body", async () => {
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-app-pair-")));
  const app = createApp(makeDeps(auth, { remoteMode: { enabled: true, setEnabled: async () => {} } }));
  const invalid = await app.request("/api/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: "000000" }),
  });
  expect(invalid.status).toBe(401);
  const malformed = await app.request("/api/pair", { method: "POST", body: "{" });
  expect(malformed.status).toBe(400);
});

test("admin status, remote mode, revoke devices, and pairing code URL rules", async () => {
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-app-admin-")));
  let remote = false;
  const setCalls: boolean[] = [];
  const remoteMode = {
    get enabled() {
      return remote;
    },
    async setEnabled(enabled: boolean) {
      setCalls.push(enabled);
      remote = enabled;
    },
  };
  const app = createApp(
    makeDeps(auth, {
      remoteMode,
      coordinator: {
        isConnected: () => true,
        sendMessage: async () => {
          throw new Error("not used");
        },
        replyPermission: async () => {},
      },
      port: 4788,
      remoteURL: "https://mac.tail.ts.net",
      pwaURL: "https://hazel.vercel.app",
      allowedOrigins: ["https://hazel.vercel.app"],
    }),
  );
  const adminHeaders = { Authorization: `Bearer ${auth.adminToken}` };

  const denied = await app.request("/api/admin/remote-mode", {
    method: "POST",
    headers: { ...adminHeaders, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  expect(denied.status).toBe(200);
  expect(setCalls).toEqual([true]);

  const status = await (await app.request("/api/admin/status", { headers: adminHeaders })).json();
  expect(status).toEqual({
    remoteMode: true,
    opencodeConnected: true,
    port: 4788,
    remoteURL: "https://mac.tail.ts.net",
    pwaURL: "https://hazel.vercel.app",
  });

  const pairing = await app.request("/api/admin/pairing-code", { method: "POST", headers: adminHeaders });
  expect(pairing.status).toBe(200);
  const payload = (await pairing.json()) as { code: string; expiresAt: number; url: string };
  expect(payload.code).toMatch(/^\d{6}$/);
  expect(payload.url).toBe(
    `https://hazel.vercel.app/#pair=${payload.code}&api=${encodeURIComponent("https://mac.tail.ts.net")}`,
  );

  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: payload.code }),
  });
  const { token } = (await paired.json()) as { token: string };
  expect(auth.hasValidDeviceToken(token)).toBe(true);
  const revoked = await app.request("/api/admin/revoke-devices", { method: "POST", headers: adminHeaders });
  expect(revoked.status).toBe(204);
  expect(auth.hasValidDeviceToken(token)).toBe(false);

  await app.request("/api/admin/remote-mode", {
    method: "POST",
    headers: { ...adminHeaders, "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  expect((await app.request("/api/admin/pairing-code", { method: "POST", headers: adminHeaders })).status).toBe(403);
});

test("pairing code without pwaURL uses legacy remote URL and requires configured URLs", async () => {
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-app-url-")));
  const adminHeaders = { Authorization: `Bearer ${auth.adminToken}` };
  const on = { enabled: true, setEnabled: async () => {} };

  const missing = createApp(makeDeps(auth, { remoteMode: on }));
  expect((await missing.request("/api/admin/pairing-code", { method: "POST", headers: adminHeaders })).status).toBe(400);

  const legacy = createApp(
    makeDeps(auth, { remoteMode: on, remoteURL: "https://mac.tail.ts.net" }),
  );
  const res = await legacy.request("/api/admin/pairing-code", { method: "POST", headers: adminHeaders });
  expect(res.status).toBe(200);
  const payload = (await res.json()) as { code: string; url: string };
  expect(payload.url).toBe(`https://mac.tail.ts.net/#pair=${payload.code}`);

  const pwaWithoutRemote = createApp(
    makeDeps(auth, { remoteMode: on, pwaURL: "https://hazel.vercel.app" }),
  );
  expect(
    (await pwaWithoutRemote.request("/api/admin/pairing-code", { method: "POST", headers: adminHeaders })).status,
  ).toBe(400);
});

test("CORS allows configured and localhost dev origins with preflight", async () => {
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-app-cors-")));
  const app = createApp(
    makeDeps(auth, { allowedOrigins: ["https://hazel.vercel.app"] }),
  );

  const preflight = await app.request("/api/health", {
    method: "OPTIONS",
    headers: { Origin: "https://hazel.vercel.app" },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("https://hazel.vercel.app");
  expect(preflight.headers.get("Vary")).toBe("Origin");
  expect(preflight.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type");
  expect(preflight.headers.get("Access-Control-Allow-Methods")).toBe("GET,POST,OPTIONS");

  const dev = await app.request("/api/health", { headers: { Origin: "http://localhost:5173" } });
  expect(dev.status).toBe(200);
  expect(dev.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");

  const devLoopback = await app.request("/api/health", { headers: { Origin: "http://127.0.0.1:5173" } });
  expect(devLoopback.headers.get("Access-Control-Allow-Origin")).toBe("http://127.0.0.1:5173");

  const disallowed = await app.request("/api/health", { headers: { Origin: "https://evil.example" } });
  expect(disallowed.headers.get("Access-Control-Allow-Origin")).toBeNull();
});
