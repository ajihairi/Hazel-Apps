import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { readOrCreateAdminToken } from "./config";

const PAIRING_CODE_TTL_MS = 5 * 60_000;

interface AuthFile {
  deviceTokens: string[];
  pairingCode?: { code: string; expiresAt: number } | null;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export class AuthStore {
  readonly adminToken: string;
  private readonly authPath: string;
  private readonly clock: () => number;
  private deviceTokens: string[] = [];
  private pairingCode: { code: string; expiresAt: number } | null = null;

  constructor(configDir: string, clock: () => number = () => Date.now()) {
    this.clock = clock;
    this.adminToken = readOrCreateAdminToken(configDir);
    this.authPath = join(configDir, "auth.json");
    this.load();
  }

  private load(): void {
    if (!existsSync(this.authPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.authPath, "utf8")) as Partial<AuthFile>;
      if (Array.isArray(parsed.deviceTokens)) {
        this.deviceTokens = parsed.deviceTokens.filter((t): t is string => typeof t === "string");
      }
      if (
        parsed.pairingCode &&
        typeof parsed.pairingCode.code === "string" &&
        typeof parsed.pairingCode.expiresAt === "number"
      ) {
        this.pairingCode = parsed.pairingCode;
      }
    } catch {
      this.deviceTokens = [];
      this.pairingCode = null;
    }
  }

  private persist(): void {
    const data: AuthFile = {
      deviceTokens: this.deviceTokens,
      pairingCode: this.pairingCode,
    };
    const tmpPath = `${this.authPath}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, this.authPath);
    chmodSync(this.authPath, 0o600);
  }

  createPairingCode(remoteModeEnabled: boolean): { code: string; expiresAt: number } {
    if (!remoteModeEnabled) throw new Error("Remote mode is disabled");
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const expiresAt = this.clock() + PAIRING_CODE_TTL_MS;
    this.pairingCode = { code, expiresAt };
    this.persist();
    return { code, expiresAt };
  }

  exchangePairingCode(code: string): string | null {
    const pending = this.pairingCode;
    if (!pending) return null;
    if (this.clock() >= pending.expiresAt) {
      this.pairingCode = null;
      this.persist();
      return null;
    }
    if (!safeEqual(code, pending.code)) return null;

    const token = randomBytes(32).toString("hex");
    this.pairingCode = null;
    this.deviceTokens.push(token);
    this.persist();
    return token;
  }

  hasValidDeviceToken(token: string | undefined): boolean {
    if (!token) return false;
    return this.deviceTokens.some((candidate) => safeEqual(token, candidate));
  }

  hasValidAdminToken(token: string | undefined): boolean {
    if (!token) return false;
    return safeEqual(token, this.adminToken);
  }

  revokeDevices(): void {
    this.deviceTokens = [];
    this.persist();
  }
}
