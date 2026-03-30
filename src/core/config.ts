import fs from "fs/promises";
import yaml from "js-yaml";
import path from "path";

export interface Config {
  rootDir: string;
  dbPath: string;
  ignore: string[];
}

interface RawConfig {
  ROOT_DIR?: string;
  DB_PATH?: string;
  ignore?: string[];
}

const DEFAULT_ROOT_DIR = process.cwd();
const DEFAULT_DB_PATH = "markdown_ids.db";
const CONFIG_FILE = path.join(process.cwd(), "config.yml");

export async function loadConfig(configPath = CONFIG_FILE): Promise<Config> {
  try {
    const data = await fs.readFile(configPath, "utf8");
    const cfg = yaml.load(data) as RawConfig;
    return {
      rootDir: cfg?.ROOT_DIR || DEFAULT_ROOT_DIR,
      dbPath: cfg?.DB_PATH || DEFAULT_DB_PATH,
      ignore: cfg?.ignore || [],
    };
  } catch {
    return {
      rootDir: DEFAULT_ROOT_DIR,
      dbPath: DEFAULT_DB_PATH,
      ignore: [],
    };
  }
}
