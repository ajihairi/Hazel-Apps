import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config";

test("loadConfig reads config.json and env overrides it", () => {
  const root = mkdtempSync(join(tmpdir(), "hazel-config-"));
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  // create config dir via first load, then write config.json
  loadConfig({ HAZEL_CONFIG_DIR: configDir, HAZEL_DATA_DIR: dataDir });
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      port: 4900,
      remoteURL: "https://mac.tail.ts.net/",
      pwaURL: "https://pwa.vercel.app/",
      allowedOrigins: ["https://pwa.vercel.app"],
    }),
  );
  const fromFile = loadConfig({ HAZEL_CONFIG_DIR: configDir, HAZEL_DATA_DIR: dataDir });
  expect(fromFile.port).toBe(4900);
  expect(fromFile.remoteURL).toBe("https://mac.tail.ts.net");
  expect(fromFile.pwaURL).toBe("https://pwa.vercel.app");
  expect(fromFile.allowedOrigins).toEqual(["https://pwa.vercel.app"]);

  const overridden = loadConfig({
    HAZEL_CONFIG_DIR: configDir,
    HAZEL_DATA_DIR: dataDir,
    HAZEL_PORT: "4911",
    HAZEL_REMOTE_URL: "https://other.ts.net",
    HAZEL_ALLOWED_ORIGINS: "https://a.app,https://b.app",
  });
  expect(overridden.port).toBe(4911);
  expect(overridden.remoteURL).toBe("https://other.ts.net");
  expect(overridden.allowedOrigins).toEqual(["https://a.app", "https://b.app"]);
});
