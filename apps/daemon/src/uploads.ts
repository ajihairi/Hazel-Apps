import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Attachment } from "./types";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface StoredUploadRecord {
  id: string;
  name: string;
  mime: string;
  size: number;
  secret: string;
  storedName: string;
  path: string;
}

export class UploadTooLargeError extends Error {
  constructor(limit = MAX_UPLOAD_BYTES) {
    super(`upload exceeds ${limit} bytes`);
    this.name = "UploadTooLargeError";
  }
}

const ID_PATTERN = /^att_[A-Za-z0-9-]+$/;

function sanitizeBaseName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  return base
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 200);
}

function isSafeStoredName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 200 &&
    !name.includes("/") &&
    !name.includes("\\") &&
    name !== "." &&
    name !== ".."
  );
}

export class UploadStore {
  private readonly filesDir: string;
  private readonly metaDir: string;

  constructor(rootDir: string) {
    const root = resolve(rootDir);
    this.filesDir = join(root, "files");
    this.metaDir = join(root, "meta");
  }

  async save(file: File): Promise<{ attachment: Attachment; path: string }> {
    if (file.size > MAX_UPLOAD_BYTES) throw new UploadTooLargeError();

    const id = `att_${randomUUID()}`;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length > MAX_UPLOAD_BYTES) throw new UploadTooLargeError();

    const clean = sanitizeBaseName(file.name || "");
    const storedName = clean.length > 0 ? clean : `file-${id}`;
    const mime = file.type && file.type.trim() ? file.type : "application/octet-stream";
    const secret = randomBytes(24).toString("hex");
    const size = bytes.length;

    const dir = join(this.filesDir, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, storedName);
    await writeFile(path, bytes, { mode: 0o600 });

    await mkdir(this.metaDir, { recursive: true, mode: 0o700 });
    const meta = { id, name: storedName, mime, size, secret, storedName };
    await writeFile(join(this.metaDir, `${id}.json`), JSON.stringify(meta), { mode: 0o600 });

    const attachment: Attachment = {
      id,
      name: storedName,
      mime,
      size,
      url: `/api/uploads/${id}?k=${secret}`,
    };
    return { attachment, path };
  }

  async get(id: string): Promise<StoredUploadRecord | null> {
    if (!ID_PATTERN.test(id)) return null;
    let parsed: Record<string, unknown>;
    try {
      const raw = await readFile(join(this.metaDir, `${id}.json`), "utf8");
      const value = JSON.parse(raw);
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      parsed = value as Record<string, unknown>;
    } catch {
      return null;
    }

    const storedName = parsed.storedName;
    if (typeof storedName !== "string" || !isSafeStoredName(storedName)) return null;
    if (typeof parsed.secret !== "string" || typeof parsed.name !== "string") return null;
    if (typeof parsed.mime !== "string" || typeof parsed.size !== "number") return null;

    return {
      id,
      name: parsed.name,
      mime: parsed.mime,
      size: parsed.size,
      secret: parsed.secret,
      storedName,
      path: join(this.filesDir, id, storedName),
    };
  }

  async pathFor(id: string): Promise<string | null> {
    const record = await this.get(id);
    if (!record) return null;
    try {
      const info = await stat(record.path);
      return info.isFile() ? record.path : null;
    } catch {
      return null;
    }
  }

  async verify(
    id: string,
    key: string,
  ): Promise<{ path: string; name: string; mime: string; size: number } | null> {
    const record = await this.get(id);
    if (!record) return null;
    const provided = createHash("sha256").update(key).digest();
    const expected = createHash("sha256").update(record.secret).digest();
    if (!timingSafeEqual(provided, expected)) return null;
    try {
      const info = await stat(record.path);
      if (!info.isFile()) return null;
    } catch {
      return null;
    }
    return { path: record.path, name: record.name, mime: record.mime, size: record.size };
  }
}
