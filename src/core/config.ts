import fs from "fs/promises";
import yaml from "js-yaml";
import path from "path";

export interface Config {
  /** All directories to scan. First entry is the "primary" root used as default for new note creation. */
  rootDirs: string[];
  /** Convenience: rootDirs[0]. Backward-compatible getter for callers that expect a single root. */
  rootDir: string;
  dbPath: string;
  ignore: string[];
}

interface RawConfig {
  ROOT_DIR?: string;       // legacy single-root form
  ROOT_DIRS?: string[];    // new multi-root form
  DB_PATH?: string;
  ignore?: string[];
}

const DEFAULT_ROOT_DIR = process.cwd();
const DEFAULT_DB_PATH = "markdown_ids.db";
const CONFIG_FILE = path.join(process.cwd(), "config.yml");

function buildConfig(rootDirs: string[], dbPath: string, ignore: string[]): Config {
  return {
    rootDirs,
    rootDir: rootDirs[0] ?? DEFAULT_ROOT_DIR,
    dbPath,
    ignore,
  };
}

export async function loadConfig(configPath = CONFIG_FILE): Promise<Config> {
  try {
    const data = await fs.readFile(configPath, "utf8");
    const cfg = yaml.load(data) as RawConfig | null;

    let rootDirs: string[];
    if (cfg?.ROOT_DIRS && Array.isArray(cfg.ROOT_DIRS) && cfg.ROOT_DIRS.length > 0) {
      rootDirs = cfg.ROOT_DIRS;
      if (cfg.ROOT_DIR) {
        console.warn(
          "⚠ Both ROOT_DIR and ROOT_DIRS set in config.yml — using ROOT_DIRS, ignoring ROOT_DIR"
        );
      }
    } else if (cfg?.ROOT_DIR) {
      rootDirs = [cfg.ROOT_DIR];
    } else {
      rootDirs = [DEFAULT_ROOT_DIR];
    }

    return buildConfig(
      rootDirs,
      cfg?.DB_PATH || DEFAULT_DB_PATH,
      cfg?.ignore || []
    );
  } catch {
    return buildConfig([DEFAULT_ROOT_DIR], DEFAULT_DB_PATH, []);
  }
}
