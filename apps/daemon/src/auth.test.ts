import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStore } from "./auth";
import { loadConfig } from "./config";

test("pairing code requires remote mode, is single-use and expires", () => {
  let now = 1000;
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-auth-")), () => now);
  expect(() => auth.createPairingCode(false)).toThrow();
  const { code, expiresAt } = auth.createPairingCode(true);
  expect(code).toMatch(/^\d{6}$/);
  expect(expiresAt).toBe(1000 + 5 * 60_000);
  const token = auth.exchangePairingCode(code);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(auth.hasValidDeviceToken(token ?? undefined)).toBe(true);
  expect(auth.exchangePairingCode(code)).toBeNull();
  const second = auth.createPairingCode(true);
  now += 5 * 60_000 + 1;
  expect(auth.exchangePairingCode(second.code)).toBeNull();
  auth.revokeDevices();
  expect(auth.hasValidDeviceToken(token ?? undefined)).toBe(false);
});

test("auth persists device tokens and admin token is stable with private modes", () => {
  const dir = mkdtempSync(join(tmpdir(), "hazel-auth-persist-"));
  const auth = new AuthStore(dir);
  const { code } = auth.createPairingCode(true);
  const token = auth.exchangePairingCode(code) as string;
  expect(auth.hasValidAdminToken(auth.adminToken)).toBe(true);
  expect(auth.hasValidAdminToken("wrong")).toBe(false);
  expect(auth.hasValidDeviceToken(undefined)).toBe(false);

  const reopened = new AuthStore(dir);
  expect(reopened.adminToken).toBe(auth.adminToken);
  expect(reopened.hasValidDeviceToken(token)).toBe(true);
  expect(statSync(join(dir, "admin-token")).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "auth.json")).mode & 0o777).toBe(0o600);
});

test("loadConfig uses defaults, env overrides, and creates private dirs", () => {
  const base = mkdtempSync(join(tmpdir(), "hazel-config-"));
  const configDir = join(base, "config");
  const dataDir = join(base, "data");
  const config = loadConfig({
    HAZEL_CONFIG_DIR: configDir,
    HAZEL_DATA_DIR: dataDir,
    HAZEL_REMOTE_URL: "https://mac.tail.ts.net/",
    HAZEL_PWA_URL: "https://hazel.vercel.app/",
    HAZEL_ALLOWED_ORIGINS: "https://a.example, https://b.example",
  });
  expect(config.port).toBe(4788);
  expect(config.remoteURL).toBe("https://mac.tail.ts.net");
  expect(config.pwaURL).toBe("https://hazel.vercel.app");
  expect(config.allowedOrigins).toEqual(["https://a.example", "https://b.example"]);
  expect(config.adminToken).toMatch(/^[0-9a-f]{64}$/);
  expect(statSync(configDir).mode & 0o777).toBe(0o700);
  expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  expect(statSync(join(configDir, "admin-token")).mode & 0o777).toBe(0o600);
  expect(loadConfig({ HAZEL_CONFIG_DIR: configDir, HAZEL_DATA_DIR: dataDir, HAZEL_PORT: "5000" }).adminToken).toBe(
    config.adminToken,
  );
  expect(loadConfig({ HAZEL_CONFIG_DIR: configDir, HAZEL_DATA_DIR: dataDir, HAZEL_PORT: "5000" }).port).toBe(5000);
});
