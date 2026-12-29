import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export interface DaemonConfig {
  configDir: string;
  dataDir: string;
  adminToken: string;
  port: number;
  remoteURL: string | null;
  pwaURL: string | null;
  allowedOrigins: string[];
}

function normalizeURL(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 4788;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Invalid HAZEL_PORT: ${value}`);
  }
  return port;
}

function parseOrigins(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

interface FileConfig {
  port?: number;
  remoteURL?: string;
  pwaURL?: string;
  allowedOrigins?: string[];
}

function readConfigFile(configDir: string): FileConfig {
  const path = join(configDir, "config.json");
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const config: FileConfig = {};
    if (typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port >= 0 && raw.port <= 65535) {
      config.port = raw.port;
    }
    if (typeof raw.remoteURL === "string") config.remoteURL = raw.remoteURL;
    if (typeof raw.pwaURL === "string") config.pwaURL = raw.pwaURL;
    if (Array.isArray(raw.allowedOrigins)) {
      config.allowedOrigins = raw.allowedOrigins.filter((origin): origin is string => typeof origin === "string");
    }
    return config;
  } catch {
    return {};
  }
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function readOrCreateAdminToken(configDir: string): string {
  ensurePrivateDir(configDir);
  const tokenPath = join(configDir, "admin-token");
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, "utf8").trim();
    if (existing) {
      chmodSync(tokenPath, 0o600);
      return existing;
    }
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  chmodSync(tokenPath, 0o600);
  return token;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): DaemonConfig {
  const configDir = env.HAZEL_CONFIG_DIR?.trim() || join(homedir(), ".config", "hazel");
  const dataDir = env.HAZEL_DATA_DIR?.trim() || join(homedir(), ".local/share", "hazel");

  ensurePrivateDir(configDir);
  ensurePrivateDir(dataDir);
  const adminToken = readOrCreateAdminToken(configDir);
  const fileConfig = readConfigFile(configDir);

  return {
    configDir,
    dataDir,
    adminToken,
    port:
      env.HAZEL_PORT !== undefined && env.HAZEL_PORT.trim() !== ""
        ? parsePort(env.HAZEL_PORT)
        : fileConfig.port ?? 4788,
    remoteURL:
      env.HAZEL_REMOTE_URL !== undefined
        ? normalizeURL(env.HAZEL_REMOTE_URL)
        : normalizeURL(fileConfig.remoteURL),
    pwaURL:
      env.HAZEL_PWA_URL !== undefined
        ? normalizeURL(env.HAZEL_PWA_URL)
        : normalizeURL(fileConfig.pwaURL),
    allowedOrigins:
      env.HAZEL_ALLOWED_ORIGINS !== undefined
        ? parseOrigins(env.HAZEL_ALLOWED_ORIGINS)
        : (fileConfig.allowedOrigins ?? []).map((origin) => origin.trim()).filter(Boolean),
  };
}
