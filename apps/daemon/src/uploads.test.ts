import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_UPLOAD_BYTES, UploadStore, UploadTooLargeError } from "./uploads";

function tempStore(): UploadStore {
  return new UploadStore(mkdtempSync(join(tmpdir(), "hazel-uploads-")));
}

test("save stores bytes and metadata, verify accepts key and rejects wrong key/id", async () => {
  const store = tempStore();
  const { attachment, path } = await store.save(new File(["hello"], "note.txt", { type: "text/plain" }));

  expect(attachment.id.startsWith("att_")).toBe(true);
  expect(attachment.name).toBe("note.txt");
  expect(attachment.mime.startsWith("text/plain")).toBe(true);
  expect(attachment.size).toBe(5);
  expect(attachment.url).toBe(`/api/uploads/${attachment.id}?k=${(await store.get(attachment.id))?.secret}`);
  expect(readFileSync(path, "utf8")).toBe("hello");
  expect(statSync(path).mode & 0o777).toBe(0o600);

  const record = await store.get(attachment.id);
  expect(record?.path).toBe(path);
  expect(await store.pathFor(attachment.id)).toBe(path);

  const verified = await store.verify(attachment.id, record!.secret);
  expect(verified).toEqual({ path, name: "note.txt", mime: attachment.mime, size: 5 });
  expect(await store.verify(attachment.id, "wrong-key")).toBeNull();
  expect(await store.verify("att_missing", record!.secret)).toBeNull();
  expect(await store.get("../etc/passwd")).toBeNull();
});

test("save falls back for missing mime and sanitizes path traversal names", async () => {
  const store = tempStore();
  const { attachment, path } = await store.save(new File(["x"], "../../etc/passwd", { type: "" }));
  expect(attachment.name).toBe("passwd");
  expect(attachment.mime).toBe("application/octet-stream");
  expect(path.endsWith(join(attachment.id, "passwd"))).toBe(true);

  const unnamed = await store.save(new File(["y"], "", { type: "image/png" }));
  expect(unnamed.attachment.name).toBe(`file-${unnamed.attachment.id}`);

  const dots = await store.save(new File(["z"], "..", { type: "text/plain" }));
  expect(dots.attachment.name).toBe(`file-${dots.attachment.id}`);
});

test("save rejects files over the size limit", async () => {
  const store = tempStore();
  const big = new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "big.bin", { type: "application/octet-stream" });
  await expect(store.save(big)).rejects.toBeInstanceOf(UploadTooLargeError);
  expect(await store.get("att_anything")).toBeNull();
});
