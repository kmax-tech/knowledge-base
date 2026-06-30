import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { loadConfig } from "../src/core/config.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/config");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
});

test("loadConfig reads config.yml correctly", async () => {
  const configPath = path.join(tmpDir, "config.yml");
  await fs.writeFile(configPath, `
ROOT_DIR: "/some/path"
DB_PATH: "/some/db.sqlite"
ignore:
  - node_modules
  - "*.tmp.md"
`, "utf8");

  const config = await loadConfig(configPath);
  expect(config.rootDir).toBe("/some/path");
  expect(config.dbPath).toBe("/some/db.sqlite");
  expect(config.ignore).toEqual(["node_modules", "*.tmp.md"]);
});

test("loadConfig returns defaults when file is missing", async () => {
  const config = await loadConfig(path.join(tmpDir, "nonexistent.yml"));

  expect(config.rootDir).toBe(process.cwd());
  expect(config.dbPath).toBe("markdown_ids.db");
  expect(config.ignore).toEqual([]);
});

test("loadConfig handles empty config file", async () => {
  const configPath = path.join(tmpDir, "empty.yml");
  await fs.writeFile(configPath, "", "utf8");

  const config = await loadConfig(configPath);
  expect(config.rootDir).toBe(process.cwd());
  expect(config.dbPath).toBe("markdown_ids.db");
  expect(config.ignore).toEqual([]);
});
